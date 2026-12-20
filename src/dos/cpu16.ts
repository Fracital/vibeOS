// vibeDOS i386 16/32-bit x86 CPU (Real Mode, 32-bit Protected Mode, V86, Paging) with DOSBox callback traps.

import { DosMemory } from './memory';
import {
	CR0_ET,
	CR0_PE,
	CR0_PG,
	CR0_TS,
	CR4_PAE,
	TLB_FLAG_DIRECT_RAM,
	TLB_FLAG_DIRTY,
	TLB_FLAG_USER,
	TLB_FLAG_WRITABLE,
	X86Mmu,
} from './mmu';
import { DosWasmJit } from './dosWasmJit';
import type { HyperVEnlightenments } from './hyperv';
import {
	HV_X64_MSR_APIC_ASSIST_PAGE,
	HV_X64_MSR_REFERENCE_TSC,
	createHypervisorWasm,
	type HyperVApicAssistPage,
	type HyperVReferenceTscPage,
	type HypervisorWasmAccelerator,
} from './hypervisorWasm';
import {
	CpuIdController,
	EFER_LMA,
	EFER_NXE,
	EFER_SCE,
	MSR_IA32_CSTAR,
	MSR_IA32_EFER,
	MSR_IA32_FS_BASE,
	MSR_IA32_GS_BASE,
	MSR_IA32_KERNEL_GS_BASE,
	MSR_IA32_LSTAR,
	MSR_IA32_SFMASK,
	MSR_IA32_STAR,
	MSR_IA32_TSC_AUX,
	UnifiedMsrBank,
	joinU64,
	splitU64,
} from './cpuidMsr';
import { SimdUnit } from './sse2';
import { execSse2Opcode0F, type Sse2Host } from './sse2Decode';
import { X87MmxUnit, type X87MemAccess, type X87MmxState } from './x87Mmx';
import { YmmBank } from './avxFmaCrypto';
import { X64Engine, X64Fault, type X64PhysMemory } from './x64';
import { vexExecute, legacyExecute, legacyClaims, type VexHost } from './vexExec';
import {
	CpuFaultError,
	createXsaveState,
	xgetbv,
	xrstor,
	xrstors,
	xsave,
	xsavec,
	xsaveopt,
	xsaves,
	xsetbv,
	type XsaveMemory,
	type XsaveState,
} from './xsaveSystem';
import {
	CpuException,
	type DescriptorMemory,
	type DescriptorTableReg,
	EXC_DE,
	EXC_DF,
	EXC_GP,
	EXC_NP,
	EXC_PF,
	EXC_UD,
	type SegmentReg,
	type SystemSegReg,
	dispatchProtectedInterrupt,
	isCodeSegment,
	isConformingCode,
	isReadableSegment,
	isSystemSegment,
	isWritableSegment,
	loadCodeSegment,
	loadDataSegment,
	loadLdtDescriptor,
	loadSegmentDescriptor,
	loadTrDescriptor,
	makeNullSegment,
	makeNullSystemSeg,
	makeRealModeSegment,
	performProtectedIret,
	readTssStack,
	tryLoadCallGate,
} from './pmode';

export const REG_AX = 0;
export const REG_CX = 1;
export const REG_DX = 2;
export const REG_BX = 3;
export const REG_SP = 4;
export const REG_BP = 5;
export const REG_SI = 6;
export const REG_DI = 7;

export const REG_EAX = 0;
export const REG_ECX = 1;
export const REG_EDX = 2;
export const REG_EBX = 3;
export const REG_ESP = 4;
export const REG_EBP = 5;
export const REG_ESI = 6;
export const REG_EDI = 7;

export const SREG_ES = 0;
export const SREG_CS = 1;
export const SREG_SS = 2;
export const SREG_DS = 3;
export const SREG_FS = 4;
export const SREG_GS = 5;

export const FLAG_CF = 0x0001;
export const FLAG_PF = 0x0004;
export const FLAG_AF = 0x0010;
export const FLAG_ZF = 0x0040;
export const FLAG_SF = 0x0080;
export const FLAG_TF = 0x0100;
export const FLAG_IF = 0x0200;
export const FLAG_DF = 0x0400;
export const FLAG_OF = 0x0800;
export const FLAG_IOPL_MASK = 0x3000;
export const FLAG_NT = 0x4000;
export const FLAG_RF = 0x00010000;
export const FLAG_VM = 0x00020000;
export const FLAG_AC = 0x00040000;
export const FLAG_ID = 0x00200000;

const FLAGS_FIXED_ON = 0x0002;
const FLAGS_MASK_16 = 0x7FD5;
const EFLAGS_MASK = 0x00277FD5;

const PARITY_TABLE = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
	let bits = 0;
	let v = i;
	while (v) {
		bits += v & 1;
		v >>= 1;
	}
	PARITY_TABLE[i] = (bits & 1) === 0 ? FLAG_PF : 0;
}

const COLD_PREFIX_OP = new Uint8Array(256);
for (const p of [0x26, 0x2E, 0x36, 0x3E, 0x64, 0x65, 0x66, 0x67, 0xF0, 0xF2, 0xF3]) {
	COLD_PREFIX_OP[p] = 1;
}

const COLD_SYS_OP = new Uint8Array(256);
for (const op of [
	0x0F, 0x17, 0x6C, 0x6D, 0x6E, 0x6F, 0x8E, 0x90, 0x9A, 0x9D,
	0xC4, 0xC5, 0xCA, 0xCB, 0xCC, 0xCD, 0xCE, 0xCF,
	0xE4, 0xE5, 0xE6, 0xE7, 0xEA, 0xEC, 0xED, 0xEE, 0xEF, 0xF1, 0xF4, 0xFA, 0xFB, 0xFE, 0xFF,
]) {
	COLD_SYS_OP[op] = 1;
}

function sign8(v: number): number {
	return (v << 24) >> 24;
}

function sign16(v: number): number {
	return (v << 16) >> 16;
}

function sign32(v: number): number {
	return v | 0;
}

// CRC32 instruction step over the low `bytes` bytes of v (Castagnoli polynomial, reflected)
function crc32c(crc: number, v: number, bytes: number): number {
	let c = crc >>> 0;
	for (let b = 0; b < bytes; b++) {
		c = (c ^ ((v >>> (b * 8)) & 0xFF)) >>> 0;
		for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? ((c >>> 1) ^ 0x82F63B78) >>> 0 : c >>> 1;
	}
	return c >>> 0;
}

const MASK64 = 0xFFFFFFFFFFFFFFFFn;

// cpu16 keeps only the low 32 bits of the gdt, idt, ldt and tss bases, while a 64-bit kernel
// (windows 11: gdt at 0xfffff8020d361fb0) places them above 4 GiB. x64 holds the full base, so
// it wins whenever cpu16 has not loaded a different table since.
function widenTableBase(full: bigint, low32: number): bigint {
	return (Number(full & 0xFFFFFFFFn) >>> 0) === (low32 >>> 0) ? full : BigInt(low32 >>> 0);
}

// map a 32-bit linear address that cpu16 derived from a truncated table base back onto the
// full 64-bit table address, or null when the address is not inside that table.
function widenTableLinear(full: bigint, limit: number, low32: number, addr: number): bigint | null {
	if ((full >> 32n) === 0n) return null;
	const lo = Number(full & 0xFFFFFFFFn) >>> 0;
	if (lo !== (low32 >>> 0)) return null;
	const delta = ((addr >>> 0) - lo) >>> 0;

	// the 16 spare bytes cover the upper half of 16-byte long mode tss and gate descriptors
	if (delta > (limit >>> 0) + 16) return null;
	return (full + BigInt(delta)) & MASK64;
}

interface ModRmResult {
	mod: number;
	reg: number;
	rm: number;
	segIdx: number;
	off: number;
}

export class Cpu16 {
	readonly memory: DosMemory;
	readonly mmu: X86Mmu;
	readonly jit: DosWasmJit;
	private readonly ram: Uint8Array;
	private readonly ram16: Uint16Array;
	private readonly ram32: Uint32Array;
	private readonly ramView: DataView;
	private readonly jitCodePages: Uint8Array;
	private readonly tlbTag: Uint32Array;
	private readonly tlbPhys: Uint32Array;
	private readonly tlbFlags: Uint8Array;
	readonly regs = new Uint32Array(8);
	readonly sregs = new Uint16Array(6);
	readonly segCache: SegmentReg[] = [
		makeRealModeSegment(0),
		makeRealModeSegment(0),
		makeRealModeSegment(0),
		makeRealModeSegment(0),
		makeRealModeSegment(0),
		makeRealModeSegment(0),
	];
	readonly dr = new Uint32Array(8);

	eip = 0;
	eflags = FLAGS_FIXED_ON | FLAG_IF;

	gdtr: DescriptorTableReg = { base: 0, limit: 0xFFFF };
	idtr: DescriptorTableReg = { base: 0, limit: 0x03FF };
	ldtr: SystemSegReg = makeNullSystemSeg();
	tr: SystemSegReg = makeNullSystemSeg();
	cpl = 0;

	halted = false;
	private idleHaltResume = false;
	terminated = false;
	exitCode = 0;
	cycles = 0;
	apicId = 0;
	private _cpuCount = 1;
	private _cpuidMaxBasicLeaf: number | undefined = undefined;
	hyperv: HyperVEnlightenments | null = null;
	onHostLaunchCpuid: ((subleaf: number) => { eax: number; ebx: number; ecx: number; edx: number } | null) | null = null;
	hvRefTscPage: HyperVReferenceTscPage | null = null;
	hvApicAssistPage: HyperVApicAssistPage | null = null;
	localApic: { hasPendingInterrupt(): boolean; takePendingVector(): number } | null = null;

	// Modern x86 architectural units (SSE2/SSSE3/SSE4, x87/MMX, AVX/FMA/Crypto, XSAVE, MSR/CPUID, IA-32e x86-64)
	readonly simd = new SimdUnit();
	readonly x87 = new X87MmxUnit();
	readonly ymm = new YmmBank();
	readonly xsaveState: XsaveState = createXsaveState();
	readonly msrBank: UnifiedMsrBank;
	readonly x64: X64Engine;
	lastX64Fault: X64Fault | null = null;
	private longMode64Active = false;
	private cpuidCtrl: CpuIdController;
	private readonly hvWasm: HypervisorWasmAccelerator | null;

	get cpuCount(): number {
		return this._cpuCount;
	}

	set cpuCount(value: number) {
		const next = Math.max(1, Math.min(255, Math.floor(value)));
		if (next !== this._cpuCount) {
			this._cpuCount = next;
			this.cpuidCtrl = this.buildCpuidController();
		}
	}

	get cpuidMaxBasicLeaf(): number | undefined {
		return this._cpuidMaxBasicLeaf;
	}

	set cpuidMaxBasicLeaf(value: number | undefined) {
		if (value !== this._cpuidMaxBasicLeaf) {
			this._cpuidMaxBasicLeaf = value;
			this.cpuidCtrl = this.buildCpuidController();
		}
	}

	private irqInhibit = false;
	private segOverride = -1;
	private repPrefix = 0; // 0 = none, 0xF2 = REPNE, 0xF3 = REP/REPE
	private pauseSpinCount = 0;
	private pauseYield = false;
	private has66Prefix = false;
	private op32 = false;
	private addr32 = false;
	private readonly sse2Host: Sse2Host;
	private inException = false;
	private inDoubleFault = false;
	private readonly msrs = new Map<number, { lo: number; hi: number }>();
	private fpuControlWord = 0x037F;
	private fpuStatusWord = 0x0000;
	private fpuTagWord = 0xFFFF;
	private readonly isAp: boolean;
	private readonly descMem: DescriptorMemory;
	private readonly modrm: ModRmResult = { mod: 0, reg: 0, rm: 0, segIdx: SREG_DS, off: 0 };

	// Cached current 4 KiB code page for 1-array-lookup instruction fetch.
	private codePageLinear = -1;
	private fetchPtr = -1;
	private fetchStartPtr = 0;
	private fetchEndPtr = -1;
	private fetchBaseEip = 0;

	// full cr2 of a #PF taken while delivering a compatibility mode int n, see dispatchCompatInterrupt
	private compatFaultCr2: bigint | null = null;
	private codePagePhys = 0;
	private codePageTlbEpoch = -1;
	private codePageCsSel = -1;
	private codePageCsBase = 0;
	private codePagePmode = false;
	private codePageV86 = false;
	private codePageIsUser = false;
	private codePageCsIs32 = false;

	constructor(memory: DosMemory, options?: { isAp?: boolean }) {
		const isAp = options?.isAp ?? false;
		this.isAp = isAp;
		this.memory = memory;
		this.ram = memory.ram;
		this.ram16 = memory.ram16;
		this.ram32 = memory.ram32;
		this.ramView = memory.ramView;
		this.jitCodePages = memory.jitCodePages;
		// Each AP needs its own private TLB so it never aliases or flushes BSP's WASM_META_TLB.
		this.mmu = new X86Mmu(memory, !isAp);
		this.tlbTag = this.mmu.tlbTag;
		this.tlbPhys = this.mmu.tlbPhys;
		this.tlbFlags = this.mmu.tlbFlags;
		// Preserve BSP's onSmcWrite hook when constructing an AP's disabled JIT so
		// self-modifying code and Win16 segment reloads still invalidate BSP JIT blocks.
		const prevOnSmcWrite = isAp ? memory.onSmcWrite : null;
		this.jit = new DosWasmJit(this);
		if (isAp) {
			this.jit.enabled = false;
			memory.onSmcWrite = prevOnSmcWrite;
		}
		this.descMem = {
			read8: (addr: number) =>
				this.mmu.eferLma && !this.longMode64Active
					? this.readCompatSystemLinear(addr, 1)
					: this.mmu.readLinear8(addr, false),
			read16: (addr: number) =>
				this.mmu.eferLma && !this.longMode64Active
					? this.readCompatSystemLinear(addr, 2)
					: this.mmu.readLinear16(addr, false),
			read32: (addr: number) =>
				this.mmu.eferLma && !this.longMode64Active
					? this.readCompatSystemLinear(addr, 4)
					: this.mmu.readLinear32(addr, false),
			write8: (addr: number, val: number) => {
				if (this.mmu.eferLma && !this.longMode64Active) {
					const lin = this.widenCompatSystemLinear(addr);
					if (lin !== null) {
						this.x64.phys.writeU8(this.translateCompatSystemLinear(lin, 'write'), val & 0xFF);
						return;
					}
				}
				this.mmu.writeLinear8(addr, val, false);
			},
		};
		this.hvWasm =
			!isAp && memory.wasmMemory !== null && !memory.isShared
				? createHypervisorWasm({ memory: memory.wasmMemory })
				: null;
		this.msrBank = new UnifiedMsrBank({
			isBsp: !isAp,
			onHyperVRead: (msrId) => {
				if (msrId === HV_X64_MSR_REFERENCE_TSC && this.hvRefTscPage) {
					const v = this.hvRefTscPage.readMsr();
					return joinU64(v.lo, v.hi);
				}
				if (msrId === HV_X64_MSR_APIC_ASSIST_PAGE && this.hvApicAssistPage) {
					const v = this.hvApicAssistPage.readMsr();
					return joinU64(v.lo, v.hi);
				}
				const hv = this.hyperv?.readMsr(msrId, this.apicId, this.cycles);
				return hv ? joinU64(hv.lo, hv.hi) : null;
			},
			onHyperVWrite: (msrId, value) => {
				const { lo, hi } = splitU64(value);
				if (msrId === HV_X64_MSR_REFERENCE_TSC && this.hvRefTscPage) {
					this.hvRefTscPage.writeMsr(lo, hi, this.memory.ram);
					return true;
				}
				if (msrId === HV_X64_MSR_APIC_ASSIST_PAGE && this.hvApicAssistPage) {
					this.hvApicAssistPage.writeMsr(lo, hi, this.memory.ram);
					return true;
				}
				return Boolean(this.hyperv?.writeMsr(msrId, lo, hi));
			},
		});
		this.cpuidCtrl = this.buildCpuidController();
		this.x64 = this.createX64Engine();
		this.sse2Host = {
			simd: this.simd,
			decodeModRm: () => this.decodeModRm(),
			fetch8: () => this.fetch8(),
			readMem32: (segIdx, off) => this.readMem32(segIdx, off),
			writeMem32: (segIdx, off, val) => this.writeMem32(segIdx, off, val),
			getReg32: (idx) => this.regs[idx & 7] >>> 0,
			setReg32: (idx, val) => { this.regs[idx & 7] = val >>> 0; },
			setCmpFlags: (zf, pf, cf) => {
				this.setFlag(FLAG_ZF, zf);
				this.setFlag(FLAG_PF, pf);
				this.setFlag(FLAG_CF, cf);
				this.setFlag(FLAG_OF, false);
				this.setFlag(FLAG_SF, false);
				this.setFlag(FLAG_AF, false);
			},
			readRm32: (m) => this.readRm32(m),
			writeRm32: (m, val) => this.writeRm32(m, val),
			writeMem8: (segIdx, off, val) => this.writeMem8(segIdx, off, val),
			getDefaultDataSeg: () => this.dataSegIdx(SREG_DS),
			getEdi: () => this.edi >>> 0,
		};
		this.reset();
	}

	private createX64Engine(): X64Engine {
		const mem = this.memory;
		const phys: X64PhysMemory = {
			readU8: (paddr: bigint) => mem.read8(Number(paddr)),
			readU16: (paddr: bigint) => mem.read16(Number(paddr)),
			readU32: (paddr: bigint) => mem.read32(Number(paddr)),
			readU64: (paddr: bigint) => {
				const a = Number(paddr);
				return joinU64(mem.read32(a), mem.read32(a + 4));
			},
			writeU8: (paddr: bigint, val: number) => mem.write8(Number(paddr), val),
			writeU16: (paddr: bigint, val: number) => mem.write16(Number(paddr), val),
			writeU32: (paddr: bigint, val: number) => mem.write32(Number(paddr), val),
			writeU64: (paddr: bigint, val: bigint) => {
				const a = Number(paddr);
				const { lo, hi } = splitU64(val);
				mem.write32(a, lo);
				mem.write32(a + 4, hi);
			},
			readPort8: (port: number) => mem.in8(port),
			readPort16: (port: number) => mem.in16(port),
			readPort32: (port: number) => mem.in32(port),
			writePort8: (port: number, val: number) => mem.out8(port, val),
			writePort16: (port: number, val: number) => mem.out16(port, val),
			writePort32: (port: number, val: number) => mem.out32(port, val),
		};
		const x64MetaBase = mem.allocX64MetaBase();
		if (mem.wasmMemory !== null && x64MetaBase !== null) {
			const host = phys as unknown as {
				wasmMemory?: WebAssembly.Memory;
				ramSize?: number;
				metaBase?: number;
			};
			host.wasmMemory = mem.wasmMemory;
			host.ramSize = mem.ramSize;
			host.metaBase = x64MetaBase;
		}
		// one register file for both engines: 64-bit code and compatibility mode code share xmm and ymm
		const eng = new X64Engine(phys, this.simd.xmmBytes, this.x87);
		eng.ymmHi = this.ymm.data;
		eng.ymmHiBase = 16;
		eng.ymmHiStride = 32;
		eng.onCpuid = (leaf: number, subleaf: number) => this.queryCpuid(leaf, subleaf);
		eng.onMsrRead = (msrId: number) => this.readMsrU64(msrId);
		eng.onMsrWrite = (msrId: number, value: bigint) => {
			this.writeMsrU64(msrId, value);
			return true;
		};
		eng.onHostCallback = (cbId: number) => this.memory.invokeCallback(cbId, this);
		eng.rethrowUnhandledFaults = true;
		return eng;
	}

	private isLongModeMsr(msrId: number): boolean {
		return (
			msrId === MSR_IA32_EFER ||
			msrId === MSR_IA32_STAR ||
			msrId === MSR_IA32_LSTAR ||
			msrId === MSR_IA32_CSTAR ||
			msrId === MSR_IA32_SFMASK ||
			msrId === MSR_IA32_FS_BASE ||
			msrId === MSR_IA32_GS_BASE ||
			msrId === MSR_IA32_KERNEL_GS_BASE ||
			msrId === MSR_IA32_TSC_AUX
		);
	}

	private queryCpuid(leaf: number, subleaf: number): { eax: number; ebx: number; ecx: number; edx: number } {
		const fn = leaf >>> 0;
		const sub = subleaf >>> 0;
		const res = this.cpuidCtrl.query(fn, sub);
		let eax = res.eax >>> 0;
		let ebx = res.ebx >>> 0;
		let ecx = res.ecx >>> 0;
		let edx = res.edx >>> 0;
		if (fn === 1) {
			const logicalCount = Math.max(1, this._cpuCount) & 0xFF;
			ebx = (((this.apicId & 0xFF) << 24) | (logicalCount << 16) | (res.ebx & 0x0000FFFF)) >>> 0;
			// Advertise only ECX features that both Cpu16 and X64Engine execute (legacy and VEX
			// forms through vexExec.ts). PCID stays masked: CR3 carries no PCID in either MMU;
			// x2APIC and the TSC deadline timer stay masked as before.
			const supportedEcx =
				(1 << 0) |  // SSE3
				(1 << 1) |  // PCLMULQDQ
				(1 << 9) |  // SSSE3
				(1 << 12) | // FMA
				(1 << 13) | // CMPXCHG16B (CX16)
				(1 << 19) | // SSE4.1
				(1 << 20) | // SSE4.2
				(1 << 22) | // MOVBE
				(1 << 23) | // POPCNT
				(1 << 25) | // AES
				(1 << 26) | // XSAVE
				(1 << 27) | // OSXSAVE (dynamic from CR4)
				(1 << 28) | // AVX
				(1 << 29) | // F16C
				(1 << 30) | // RDRAND
				(1 << 31);  // HYPERVISOR
			ecx = (ecx & supportedEcx) >>> 0;
			if (this._cpuCount <= 1) {
				edx = (edx & ~(1 << 28)) >>> 0;
			}
		} else if (fn === 7) {
			// EBX: FSGSBASE (0), BMI1 (3), AVX2 (5), BMI2 (8), ERMS (9), INVPCID (10), RDSEED (18),
			// ADX (19), CLFLUSHOPT (23), SHA (29). RDPID waits for the 64-bit engine's RDPID; SMEP
			// and SMAP stay masked (neither MMU enforces them), and so do the EDX speculation
			// controls, which would make Windows write IA32_SPEC_CTRL on every kernel entry.
			const supportedEbx =
				(1 << 0) | (1 << 3) | (1 << 5) | (1 << 8) | (1 << 9) | (1 << 10) | (1 << 18) | (1 << 19) | (1 << 23) | (1 << 29);
			eax = 0;
			ebx = sub === 0 ? (ebx & supportedEbx) >>> 0 : 0;
			ecx = 0;
			edx = 0;
		} else if (fn === 0x80000001) {
			// Full x86-64 Long Mode features:
			// ECX: LAHF/SAHF (0), LZCNT (5), PREFETCHW (8)
			// EDX: SYSCALL/SYSRET (11), NX (20), Page1GB (26), RDTSCP (27), LM (29)
			ecx = (ecx & ((1 << 0) | (1 << 5) | (1 << 8))) >>> 0;
			edx = (edx & ((1 << 11) | (1 << 20) | (1 << 26) | (1 << 27) | (1 << 29))) >>> 0;
		}
		return { eax, ebx, ecx, edx };
	}

	private readMsrU64(msrId: number): bigint {
		const id = msrId >>> 0;
		if (id === HV_X64_MSR_REFERENCE_TSC && this.hvRefTscPage) {
			const v = this.hvRefTscPage.readMsr();
			return joinU64(v.lo, v.hi);
		}
		if (id === HV_X64_MSR_APIC_ASSIST_PAGE && this.hvApicAssistPage) {
			const v = this.hvApicAssistPage.readMsr();
			return joinU64(v.lo, v.hi);
		}
		const hvMsr = this.hyperv?.readMsr(id, this.apicId, this.cycles);
		if (hvMsr) {
			return joinU64(hvMsr.lo, hvMsr.hi);
		}
		if (id === 0x1B) {
			const entry = this.msrs.get(0x1B);
			if (entry) return joinU64(entry.lo, entry.hi);
			return BigInt((this.apicId === 0 ? 0xFEE00900 : 0xFEE00800) >>> 0);
		}
		if (this.isLongModeMsr(id)) {
			return this.msrBank.read(id);
		}
		const entry = this.msrs.get(id);
		if (entry) {
			return joinU64(entry.lo, entry.hi);
		}
		return this.msrBank.read(id);
	}

	private writeMsrU64(msrId: number, value: bigint): void {
		const id = msrId >>> 0;
		const { lo, hi } = splitU64(value);
		if (id === HV_X64_MSR_REFERENCE_TSC && this.hvRefTscPage) {
			this.hvRefTscPage.writeMsr(lo, hi, this.memory.ram);
			return;
		}
		if (id === HV_X64_MSR_APIC_ASSIST_PAGE && this.hvApicAssistPage) {
			this.hvApicAssistPage.writeMsr(lo, hi, this.memory.ram);
			return;
		}
		if (this.hyperv?.writeMsr(id, lo, hi)) {
			return;
		}
		if (this.isLongModeMsr(id)) {
			if (id === MSR_IA32_EFER) {
				this.msrBank.write(id, value);
				this.syncLongModeState();
				return;
			}
			this.msrBank.write(id, value);
			return;
		}
		this.msrs.set(id, { lo, hi });
		try {
			this.msrBank.write(id, value);
		} catch {
			// Custom or unimplemented MSR already recorded in this.msrs.
		}
	}

	isLongModeActive(): boolean {
		return (this.msrBank.efer & EFER_LMA) !== 0n;
	}

	isLongMode64(): boolean {
		return this.longMode64Active;
	}

	private syncLongModeState(): void {
		const lma = this.msrBank.updateLma(
			(this.mmu.cr0 & CR0_PG) !== 0,
			(this.mmu.cr4 & CR4_PAE) !== 0,
		);
		const nxe = (this.msrBank.efer & EFER_NXE) !== 0n;
		this.mmu.setLongMode(lma, nxe);
		if (!lma && this.longMode64Active) {
			this.longMode64Active = false;
		}
	}

	private checkLongMode64Transition(): void {
		const cs = this.segCache[SREG_CS];
		const shouldBe64 = this.isLongModeActive() && Boolean(cs.isLong) && !cs.is32;
		if (shouldBe64 && !this.longMode64Active) {
			this.enterLongMode64();
		} else if (!shouldBe64 && this.longMode64Active) {
			this.longMode64Active = false;
		}
	}

	private enterLongMode64(): void {
		const x = this.x64;
		for (let i = 0; i < 8; i++) {
			x.regs[i] = BigInt(this.regs[i] >>> 0);
		}
		x.rip = BigInt(this.eip >>> 0);
		x.rflags = BigInt((this.eflags | FLAGS_FIXED_ON) >>> 0);
		x.cr0 = BigInt(this.mmu.cr0 >>> 0);
		x.cr2 = BigInt(this.mmu.cr2 >>> 0);
		x.cr3 = BigInt(this.mmu.cr3 >>> 0);
		x.cr4 = BigInt(this.mmu.cr4 >>> 0);
		// compatibility mode code re-enters here on every interrupt and heaven's gate far jump, so
		// keep the 64-bit table bases instead of truncating them to cpu16's 32-bit copies.
		x.gdtr = { base: widenTableBase(x.gdtr.base, this.gdtr.base), limit: this.gdtr.limit & 0xFFFF };
		x.idtr = { base: widenTableBase(x.idtr.base, this.idtr.base), limit: this.idtr.limit & 0xFFFF };
		x.ldtr = {
			selector: this.ldtr.selector & 0xFFFF,
			base: widenTableBase(x.ldtr.base, this.ldtr.base),
			limit: this.ldtr.limit >>> 0,
		};
		x.tr = {
			selector: this.tr.selector & 0xFFFF,
			base: widenTableBase(x.tr.base, this.tr.base),
			limit: this.tr.limit >>> 0,
		};
		x.es = this.sregs[SREG_ES] & 0xFFFF;
		x.cs = this.sregs[SREG_CS] & 0xFFFF;
		x.ss = this.sregs[SREG_SS] & 0xFFFF;
		x.ds = this.sregs[SREG_DS] & 0xFFFF;
		x.fs = this.sregs[SREG_FS] & 0xFFFF;
		x.gs = this.sregs[SREG_GS] & 0xFFFF;
		x.cpl = this.cpl & 3;
		x.msr.efer = this.msrBank.efer;
		x.msr.star = this.msrBank.star;
		x.msr.lstar = this.msrBank.lstar;
		x.msr.cstar = this.msrBank.cstar;
		x.msr.fmask = this.msrBank.sfmask;
		x.msr.fsBase = this.msrBank.fsBase;
		x.msr.gsBase = this.msrBank.gsBase;
		x.msr.kernelGsBase = this.msrBank.kernelGsBase;
		x.msr.tscAux = this.msrBank.tscAux;
		x.msr.apicBase = this.msrBank.apicBase;
		x.msr.pat = this.msrBank.pat;
		x.msr.miscEnable = this.msrBank.miscEnable;
		x.xcr0 = this.xsaveState.xcr0;
		x.mxcsr = this.simd.mxcsr >>> 0;
		x.tsc = BigInt(this.cycles);
		x.halted = this.halted;
		x.syncMmu();
		x.mmu.flushTlb(true);
		this.lastX64Fault = null;
		this.longMode64Active = true;
		this.codePageLinear = -1;
	}

	private loadX64SegmentDescriptor(sel: number): SegmentReg | null {
		const selector = sel & 0xFFFF;
		const ti = (selector >> 2) & 1;
		const offset = selector & 0xFFF8;
		if (ti === 0 && offset === 0) return null;
		const tableBase = ti === 0 ? this.x64.gdtr.base : BigInt(this.ldtr.base >>> 0);
		const tableLimit = ti === 0 ? (this.x64.gdtr.limit & 0xFFFF) : (this.ldtr.limit >>> 0);
		if (offset + 7 > tableLimit) return null;
		const descLinear = (tableBase + BigInt(offset)) & 0xFFFFFFFFFFFFFFFFn;
		try {
			const pLo = this.x64.mmu.translate(descLinear, 'read', 0);
			const pHi = this.x64.mmu.translate((descLinear + 4n) & 0xFFFFFFFFFFFFFFFFn, 'read', 0);
			const lo = this.x64.phys.readU32(pLo) >>> 0;
			const hi = this.x64.phys.readU32(pHi) >>> 0;
			const limitLow = lo & 0xFFFF;
			const limitHigh = (hi >>> 16) & 0x0F;
			const rawLimit = (limitLow | (limitHigh << 16)) >>> 0;
			const granularity = (hi >>> 23) & 1;
			const limit = granularity ? (((rawLimit << 12) | 0xFFF) >>> 0) : rawLimit;
			const base = (
				((lo >>> 16) & 0xFFFF) |
				((hi & 0xFF) << 16) |
				(hi & 0xFF000000)
			) >>> 0;
			const access = (hi >>> 8) & 0xFF;
			return {
				selector,
				base,
				limit,
				access,
				granularity,
				avl: ((hi >>> 20) & 1) !== 0,
				is32: ((hi >>> 22) & 1) !== 0,
				isLong: ((hi >>> 21) & 1) !== 0,
				present: (access & 0x80) !== 0,
				dpl: (access >>> 5) & 3,
				type: access & 0x0F,
			};
		} catch {
			return null;
		}
	}

	private syncX64CsAndCheckExit(prevCs: number): void {
		const lma = (this.x64.msr.efer & EFER_LMA) !== 0n;
		if (!lma) {
			this.exitLongMode64();
			return;
		}
		if (this.x64.cs !== prevCs) {
			// Read the 8-byte descriptor via 64-bit x64.mmu so canonical 64-bit kernel GDT bases
			// (e.g. Windows 11 0xfffff8020d361fb0) are never truncated to 32-bit.
			this.x64.syncMmu();
			const csSel = this.x64.cs & 0xFFFF;
			const csDesc = this.loadX64SegmentDescriptor(csSel);
			if (csDesc) {
				this.setSegmentCache(SREG_CS, csDesc);
				if (!csDesc.isLong || csDesc.is32) {
					this.exitLongMode64();
				}
			}
		}
	}

	private exitLongMode64(): void {
		this.syncLongModeState();
		this.mmu.flushTlb(true);
		const segs = [SREG_ES, SREG_CS, SREG_SS, SREG_DS, SREG_FS, SREG_GS];
		for (const s of segs) {
			const sel = this.sregs[s] & 0xFFFF;
			if ((sel & 0xFFFC) !== 0) {
				const desc =
					this.loadX64SegmentDescriptor(sel) ??
					loadSegmentDescriptor(this.descMem, sel, this.gdtr, this.ldtr);
				if (desc) {
					this.setSegmentCache(s, desc);
				}
			}
		}
		this.longMode64Active = false;
		this.codePageLinear = -1;
	}

	// ia-32e compatibility mode: long mode is active but cs is a 32-bit or 16-bit segment
	// (wow64 user code at cs 0x23). events here must use the 64-bit idt, not the legacy walker.
	isCompatibilityMode(): boolean {
		return this.mmu.eferLma && !this.longMode64Active && this.pmode && !this.v86;
	}

	private widenCompatSystemLinear(addr: number): bigint | null {
		const x = this.x64;
		return (
			widenTableLinear(x.gdtr.base, x.gdtr.limit, this.gdtr.base, addr) ??
			widenTableLinear(x.idtr.base, x.idtr.limit, this.idtr.base, addr) ??
			widenTableLinear(x.tr.base, x.tr.limit, this.tr.base, addr) ??
			widenTableLinear(x.ldtr.base, x.ldtr.limit, this.ldtr.base, addr)
		);
	}

	private translateCompatSystemLinear(lin: bigint, access: 'read' | 'write'): bigint {
		const x = this.x64;

		// compatibility mode cpl 0 code may have reloaded cr3 since x64 last ran
		if ((Number(x.cr3 & 0xFFFFFFFFn) >>> 0) !== (this.mmu.cr3 >>> 0)) {
			x.cr3 = BigInt(this.mmu.cr3 >>> 0);
			x.syncMmu();
			x.mmu.flushTlb(true);
		}
		try {
			return x.mmu.translate(lin, access, 0);
		} catch (err) {
			if (err instanceof X64Fault) {
				throw new CpuException(err.vector, err.errorCode ?? 0, Number(lin & 0xFFFFFFFFn) >>> 0);
			}
			throw err;
		}
	}

	private readCompatSystemLinear(addr: number, size: 1 | 2 | 4): number {
		const lin = this.widenCompatSystemLinear(addr);
		if (lin === null) {
			if (size === 1) return this.mmu.readLinear8(addr, false);
			if (size === 2) return this.mmu.readLinear16(addr, false);
			return this.mmu.readLinear32(addr, false);
		}
		let val = 0;
		for (let i = 0; i < size; i++) {
			const paddr = this.translateCompatSystemLinear((lin + BigInt(i)) & MASK64, 'read');
			val |= (this.x64.phys.readU8(paddr) & 0xFF) << (i * 8);
		}
		return val >>> 0;
	}

	// deliver an exception, irq or int n raised in compatibility mode through the 64-bit idt
	// with X64Engine.deliverInterrupt, then hand execution to whichever engine owns the new cs.
	private dispatchCompatInterrupt(
		vec: number,
		errorCode: number | undefined,
		isSoftwareInt: boolean,
		isException: boolean,
	): void {
		this.halted = false;
		this.enterLongMode64();
		const x = this.x64;
		const saved = {
			cpl: x.cpl,
			cs: x.cs,
			ss: x.ss,
			rsp: x.regs[4],
			rflags: x.rflags,
			rip: x.rip,
		};
		const restore = (): void => {
			x.cpl = saved.cpl;
			x.cs = saved.cs;
			x.ss = saved.ss;
			x.regs[4] = saved.rsp;
			x.rflags = saved.rflags;
			x.rip = saved.rip;
		};
		const attempt = (v: number, ec: number | undefined, soft: boolean): X64Fault | null => {
			try {
				x.deliverInterrupt(v, ec, soft);
				return null;
			} catch (err) {
				if (!(err instanceof X64Fault)) throw err;
				restore();
				if (err.vector === EXC_PF && err.cr2 !== undefined) {
					x.cr2 = err.cr2;
				}
				return err;
			}
		};

		if (isException && this.compatFaultCr2 !== null) {
			if ((vec & 0xFF) === EXC_PF) x.cr2 = this.compatFaultCr2;
			this.compatFaultCr2 = null;
		}
		let fault = attempt(vec, errorCode, isSoftwareInt);
		if (fault !== null && isSoftwareInt) {
			// int n delivery faults (dpl violations become #GP) must report the int instruction
			// itself, so undo the switch and let step() raise the fault at its start eip. the
			// full 64-bit cr2 rides along because CpuException only carries 32 bits.
			this.longMode64Active = false;
			this.codePageLinear = -1;
			this.compatFaultCr2 = fault.vector === EXC_PF && fault.cr2 !== undefined ? fault.cr2 : null;
			throw new CpuException(
				fault.vector,
				fault.errorCode ?? null,
				fault.cr2 !== undefined ? Number(fault.cr2 & 0xFFFFFFFFn) >>> 0 : null,
			);
		}
		if (fault !== null && !isException) {
			// an irq whose delivery faults raises that fault instead, and only a second failure
			// escalates to #DF
			fault = attempt(fault.vector, fault.errorCode, false);
		}
		if (fault !== null && (vec & 0xFF) !== EXC_DF) {
			fault = attempt(EXC_DF, 0, false);
		}
		if (fault !== null) {
			// triple fault: stop like the legacy path does, but report the 64-bit cause
			this.lastX64Fault = fault;
			x.halted = true;
		}
		this.mirrorX64State();

		// -1 forces a cs descriptor reload, so a failed delivery drops back to compatibility mode
		this.syncX64CsAndCheckExit(-1);
	}

	// syscall from compatibility mode enters the 64-bit kernel at IA32_CSTAR
	private compatSyscall(): void {
		if ((this.msrBank.efer & EFER_SCE) === 0n) {
			throw new CpuException(EXC_UD);
		}
		const nextEip = this.eip >>> 0;
		this.enterLongMode64();
		const x = this.x64;
		const kernelCs = Number((x.msr.star >> 32n) & 0xFFFCn);
		x.regs[1] = BigInt(nextEip);
		x.regs[11] = x.rflags & ~0x10000n;
		x.cs = kernelCs;
		x.ss = (kernelCs + 8) & 0xFFFF;
		x.cpl = 0;
		x.rip = x.msr.cstar;
		x.rflags = ((x.rflags & ~x.msr.fmask) & ~0x10000n) | 0x2n;
		this.mirrorX64State();
		this.syncX64CsAndCheckExit(-1);
	}

	private mirrorX64State(): void {
		const x = this.x64;
		for (let i = 0; i < 8; i++) {
			this.regs[i] = Number(x.regs[i] & 0xFFFFFFFFn) >>> 0;
		}
		this.eip = Number(x.rip & 0xFFFFFFFFn) >>> 0;
		this.eflags = Number(x.rflags & 0xFFFFFFFFn) >>> 0;
		this.sregs[SREG_ES] = x.es & 0xFFFF;
		this.sregs[SREG_CS] = x.cs & 0xFFFF;
		this.sregs[SREG_SS] = x.ss & 0xFFFF;
		this.sregs[SREG_DS] = x.ds & 0xFFFF;
		this.sregs[SREG_FS] = x.fs & 0xFFFF;
		this.sregs[SREG_GS] = x.gs & 0xFFFF;
		this.cpl = x.cpl & 3;
		this.halted = x.halted;
		this.mmu.cr0 = Number(x.cr0 & 0xFFFFFFFFn) >>> 0;
		this.mmu.cr2 = Number(x.cr2 & 0xFFFFFFFFn) >>> 0;
		this.mmu.cr3 = Number(x.cr3 & 0xFFFFFFFFn) >>> 0;
		this.mmu.cr4 = Number(x.cr4 & 0xFFFFFFFFn) >>> 0;
		this.gdtr.base = Number(x.gdtr.base & 0xFFFFFFFFn) >>> 0;
		this.gdtr.limit = x.gdtr.limit & 0xFFFF;
		this.idtr.base = Number(x.idtr.base & 0xFFFFFFFFn) >>> 0;
		this.idtr.limit = x.idtr.limit & 0xFFFF;
		this.tr.selector = x.tr.selector & 0xFFFF;
		this.tr.base = Number(x.tr.base & 0xFFFFFFFFn) >>> 0;
		this.tr.limit = x.tr.limit >>> 0;
		this.xsaveState.xcr0 = x.xcr0;
		this.simd.mxcsr = x.mxcsr >>> 0;
		this.msrBank.efer = x.msr.efer;
		this.msrBank.star = x.msr.star;
		this.msrBank.lstar = x.msr.lstar;
		this.msrBank.cstar = x.msr.cstar;
		this.msrBank.sfmask = x.msr.fmask;
		this.msrBank.fsBase = x.msr.fsBase;
		this.msrBank.gsBase = x.msr.gsBase;
		this.msrBank.kernelGsBase = x.msr.kernelGsBase;
		this.msrBank.tscAux = x.msr.tscAux;
	}

	private buildCpuidController(): CpuIdController {
		return new CpuIdController({
			cpuCount: this._cpuCount,
			maxBasicLeaf: this._cpuidMaxBasicLeaf,
			getApicId: () => this.apicId,
			getCr4: () => (this.longMode64Active ? this.x64.cr4 : BigInt(this.mmu.cr4 >>> 0)),
			getXcr0: () => (this.longMode64Active ? this.x64.xcr0 : this.xsaveState.xcr0),
			getXss: () => this.msrBank.xss,
			hypervisorPresent: false,
			onHyperVCpuid: (leaf, sub) => {
				if (leaf === 0x40000099 && this.onHostLaunchCpuid) {
					return this.onHostLaunchCpuid(sub);
				}
				return this.hyperv?.cpuid(leaf) ?? null;
			},
		});
	}

	private createXsaveMemory(segIdx: number): XsaveMemory {
		const segBase = this.segCache[segIdx].base >>> 0;
		const isUser = this.cpl === 3;
		return {
			readU8: (addr: bigint) => this.mmu.readLinear8((segBase + Number(addr & 0xFFFFFFFFn)) >>> 0, isUser),
			readU16: (addr: bigint) => this.mmu.readLinear16((segBase + Number(addr & 0xFFFFFFFFn)) >>> 0, isUser),
			readU32: (addr: bigint) => this.mmu.readLinear32((segBase + Number(addr & 0xFFFFFFFFn)) >>> 0, isUser),
			readU64: (addr: bigint) => {
				const base = (segBase + Number(addr & 0xFFFFFFFFn)) >>> 0;
				const lo = this.mmu.readLinear32(base, isUser);
				const hi = this.mmu.readLinear32((base + 4) >>> 0, isUser);
				return joinU64(lo, hi);
			},
			writeU8: (addr: bigint, val: number) =>
				this.mmu.writeLinear8((segBase + Number(addr & 0xFFFFFFFFn)) >>> 0, val, isUser),
			writeU16: (addr: bigint, val: number) =>
				this.mmu.writeLinear16((segBase + Number(addr & 0xFFFFFFFFn)) >>> 0, val, isUser),
			writeU32: (addr: bigint, val: number) =>
				this.mmu.writeLinear32((segBase + Number(addr & 0xFFFFFFFFn)) >>> 0, val, isUser),
			writeU64: (addr: bigint, val: bigint) => {
				const base = (segBase + Number(addr & 0xFFFFFFFFn)) >>> 0;
				const { lo, hi } = splitU64(val);
				this.mmu.writeLinear32(base, lo, isUser);
				this.mmu.writeLinear32((base + 4) >>> 0, hi, isUser);
			},
		};
	}

	private syncUnitsToXsaveState(): void {
		// Copy live x87 and SSE register files into xsaveState before XSAVE/XRSTOR.
		this.x87.exportFxsave(this.simd);
		this.xsaveState.x87Fcw = this.simd.fcw & 0xFFFF;
		this.xsaveState.x87Fsw = this.simd.fsw & 0xFFFF;
		this.xsaveState.x87Ftw = this.simd.ftw & 0xFF;
		this.xsaveState.x87Fop = this.simd.fop & 0xFFFF;
		this.xsaveState.x87Fip = (BigInt(this.simd.fcs & 0xFFFF) << 32n) | (this.simd.fip & 0xFFFFFFFFn);
		this.xsaveState.x87Fdp = (BigInt(this.simd.fds & 0xFFFF) << 32n) | (this.simd.fdp & 0xFFFFFFFFn);
		this.xsaveState.stMm.set(this.simd.stBytes);
		this.xsaveState.mxcsr = this.simd.mxcsr >>> 0;
		this.xsaveState.xmm.set(this.simd.xmmBytes);
		// the live ymm upper halves sit at r * 32 + 16 in this.ymm; XSAVE keeps them packed
		for (let r = 0; r < 16; r++) this.xsaveState.ymmHi.set(this.ymm.data.subarray(r * 32 + 16, r * 32 + 32), r * 16);
	}

	private syncXsaveStateToUnits(): void {
		// Propagate restored xsaveState back into the live x87 and SSE register files.
		this.simd.fcw = this.xsaveState.x87Fcw & 0xFFFF;
		this.simd.fsw = this.xsaveState.x87Fsw & 0xFFFF;
		this.simd.ftw = this.xsaveState.x87Ftw & 0xFF;
		this.simd.fop = this.xsaveState.x87Fop & 0xFFFF;
		this.simd.fip = this.xsaveState.x87Fip & 0xFFFFFFFFn;
		this.simd.fcs = Number((this.xsaveState.x87Fip >> 32n) & 0xFFFFn);
		this.simd.fdp = this.xsaveState.x87Fdp & 0xFFFFFFFFn;
		this.simd.fds = Number((this.xsaveState.x87Fdp >> 32n) & 0xFFFFn);
		this.simd.stBytes.set(this.xsaveState.stMm);
		this.x87.importFxrstor(this.simd);
		this.fpuControlWord = this.x87.cw & 0xFFFF;
		this.fpuStatusWord = this.x87.getStatusWord() & 0xFFFF;
		this.fpuTagWord = this.x87.tw & 0xFFFF;
		this.simd.mxcsr = this.xsaveState.mxcsr >>> 0;
		this.simd.xmmBytes.set(this.xsaveState.xmm);
		for (let r = 0; r < 16; r++) this.ymm.data.set(this.xsaveState.ymmHi.subarray(r * 16, r * 16 + 16), r * 32 + 16);
	}

	reset(): void {
		this.regs.fill(0);
		this.sregs.fill(0);
		for (let i = 0; i < 6; i++) {
			this.segCache[i] = makeRealModeSegment(0);
		}
		this.dr.fill(0);
		this.eip = 0;
		this.eflags = FLAGS_FIXED_ON | FLAG_IF;
		this.mmu.reset();
		this.gdtr = { base: 0, limit: 0xFFFF };
		this.idtr = { base: 0, limit: 0x03FF };
		this.ldtr = makeNullSystemSeg();
		this.tr = makeNullSystemSeg();
		this.cpl = 0;
		this.halted = false;
		this.idleHaltResume = false;
		this.terminated = false;
		this.exitCode = 0;
		this.cycles = 0;
		this.irqInhibit = false;
		this.inException = false;
		this.inDoubleFault = false;
		this.msrs.clear();
		this.msrBank.reset();
		this.simd.reset();
		this.x87.reset();
		this.ymm.vzeroall();
		this.xsaveState.xcr0 = 1n;
		this.xsaveState.mxcsr = 0x1F80;
		this.xsaveState.xmm.fill(0);
		this.xsaveState.ymmHi.fill(0);
		this.xsaveState.stMm.fill(0);
		this.longMode64Active = false;
		this.lastX64Fault = null;
		this.x64.regs.fill(0n);
		this.x64.rip = 0n;
		this.x64.rflags = 0x2n;
		this.x64.cr0 = 0n;
		this.x64.cr2 = 0n;
		this.x64.cr3 = 0n;
		this.x64.cr4 = 0n;
		this.x64.cr8 = 0n;

		// stale 64-bit table bases would otherwise be widened onto the next boot's tables
		this.x64.gdtr = { base: 0n, limit: 0xFFFF };
		this.x64.idtr = { base: 0n, limit: 0x03FF };
		this.x64.ldtr = { selector: 0, base: 0n, limit: 0 };
		this.x64.tr = { selector: 0, base: 0n, limit: 0 };
		this.x64.msr.reset();
		this.x64.xcr0 = 1n;
		this.x64.halted = false;
		this.x64.syncMmu();
		this.x64.mmu.flushTlb(true);
		this.codePageLinear = -1;
		this.fetchPtr = -1;
		this.fetchEndPtr = -1;
		this.jit.clearCache();
		this.x64.jit.clearCache();
	}

	invalidateCodeCache(): void {
		this.codePageLinear = -1;
		this.fetchPtr = -1;
		this.fetchEndPtr = -1;
		this.jit.clearCache();
		this.x64.jit.clearCache();
	}

	exportState(): {
		regs: number[];
		sregs: number[];
		segCache: SegmentReg[];
		dr: number[];
		eip: number;
		eflags: number;
		mmu: { cr0: number; cr2: number; cr3: number; cr4: number };
		pmode: boolean;
		v86: boolean;
		gdtr: DescriptorTableReg;
		idtr: DescriptorTableReg;
		ldtr: SystemSegReg;
		tr: SystemSegReg;
		cpl: number;
		halted: boolean;
		terminated: boolean;
		exitCode: number;
		cycles: number;
		apicId: number;
		cpuCount: number;
		irqInhibit: boolean;
		msrs: Array<[number, number, number]>;
		longMode64Active?: boolean;
		msrBank?: Record<string, string>;
		xcr0?: string;
		mxcsr?: number;
		simd?: {
			xmmBytes: number[];
			stBytes: number[];
			fcw: number;
			fsw: number;
			ftw: number;
		};
		// optional: snapshots before 2026-12-11 kept only the FXSAVE image in simd, which goes
		// stale between FXSAVEs, and no AVX upper halves
		x87?: X87MmxState;
		ymm?: number[];
		ymmHi?: number[];
		x64?: {
			regs: string[];
			rip: string;
			rflags: string;
			cr0: string;
			cr2: string;
			cr3: string;
			cr4: string;
			cr8: string;
			dr: string[];
			gdtr: { base: string; limit: number };
			idtr: { base: string; limit: number };
			ldtr: { selector: number; base: string; limit: number };
			tr: { selector: number; base: string; limit: number };
			es: number;
			cs: number;
			ss: number;
			ds: number;
			fs: number;
			gs: number;
			cpl: number;
			halted: boolean;
			mxcsr: number;
			xcr0: string;
			tsc: string;
			xmm: number[];
			msr: Record<string, string>;
		};
	} {
		const msrs = Array.from(this.msrs.entries())
			.sort((a, b) => a[0] - b[0])
			.map(([id, v]): [number, number, number] => [id >>> 0, v.lo >>> 0, v.hi >>> 0]);
		const x = this.x64;
		const hex64 = (v: bigint): string => (v & 0xFFFFFFFFFFFFFFFFn).toString(16);
		const msrBankObj: Record<string, string> = {
			efer: hex64(this.msrBank.efer),
			star: hex64(this.msrBank.star),
			lstar: hex64(this.msrBank.lstar),
			cstar: hex64(this.msrBank.cstar),
			sfmask: hex64(this.msrBank.sfmask),
			fsBase: hex64(this.msrBank.fsBase),
			gsBase: hex64(this.msrBank.gsBase),
			kernelGsBase: hex64(this.msrBank.kernelGsBase),
			tscAux: hex64(this.msrBank.tscAux),
			apicBase: hex64(this.msrBank.apicBase),
			pat: hex64(this.msrBank.pat),
			miscEnable: hex64(this.msrBank.miscEnable),
			xss: hex64(this.msrBank.xss),
		};
		return {
			regs: Array.from(this.regs),
			sregs: Array.from(this.sregs),
			segCache: this.segCache.map((s) => ({ ...s })),
			dr: Array.from(this.dr),
			eip: this.eip >>> 0,
			eflags: this.eflags >>> 0,
			mmu: this.mmu.exportState(),
			pmode: this.pmode,
			v86: this.v86,
			gdtr: { base: this.gdtr.base >>> 0, limit: this.gdtr.limit & 0xFFFF },
			idtr: { base: this.idtr.base >>> 0, limit: this.idtr.limit & 0xFFFF },
			ldtr: { ...this.ldtr },
			tr: { ...this.tr },
			cpl: this.cpl & 3,
			halted: this.halted,
			terminated: this.terminated,
			exitCode: this.exitCode,
			cycles: this.cycles,
			apicId: this.apicId,
			cpuCount: this.cpuCount,
			irqInhibit: this.irqInhibit,
			msrs,
			longMode64Active: this.longMode64Active,
			msrBank: msrBankObj,
			xcr0: hex64(this.xsaveState.xcr0),
			mxcsr: this.simd.mxcsr >>> 0,
			simd: {
				xmmBytes: Array.from(this.simd.xmmBytes),
				stBytes: Array.from(this.simd.stBytes),
				fcw: this.simd.fcw & 0xFFFF,
				fsw: this.simd.fsw & 0xFFFF,
				ftw: this.simd.ftw & 0xFF,
			},
			x87: this.x87.exportState(),
			ymm: Array.from(this.ymm.data),
			ymmHi: Array.from(this.xsaveState.ymmHi),
			x64: this.longMode64Active || (this.msrBank.efer & EFER_LMA) !== 0n
				? {
						regs: Array.from(x.regs, hex64),
						rip: hex64(x.rip),
						rflags: hex64(x.rflags),
						cr0: hex64(x.cr0),
						cr2: hex64(x.cr2),
						cr3: hex64(x.cr3),
						cr4: hex64(x.cr4),
						cr8: hex64(x.cr8),
						dr: Array.from(x.dr, hex64),
						gdtr: { base: hex64(x.gdtr.base), limit: x.gdtr.limit & 0xFFFF },
						idtr: { base: hex64(x.idtr.base), limit: x.idtr.limit & 0xFFFF },
						ldtr: { selector: x.ldtr.selector & 0xFFFF, base: hex64(x.ldtr.base), limit: x.ldtr.limit >>> 0 },
						tr: { selector: x.tr.selector & 0xFFFF, base: hex64(x.tr.base), limit: x.tr.limit >>> 0 },
						es: x.es & 0xFFFF,
						cs: x.cs & 0xFFFF,
						ss: x.ss & 0xFFFF,
						ds: x.ds & 0xFFFF,
						fs: x.fs & 0xFFFF,
						gs: x.gs & 0xFFFF,
						cpl: x.cpl & 3,
						halted: x.halted,
						mxcsr: x.mxcsr >>> 0,
						xcr0: hex64(x.xcr0),
						tsc: hex64(x.tsc),
						xmm: Array.from(x.xmm),
						msr: {
							efer: hex64(x.msr.efer),
							star: hex64(x.msr.star),
							lstar: hex64(x.msr.lstar),
							cstar: hex64(x.msr.cstar),
							fmask: hex64(x.msr.fmask),
							fsBase: hex64(x.msr.fsBase),
							gsBase: hex64(x.msr.gsBase),
							kernelGsBase: hex64(x.msr.kernelGsBase),
							tscAux: hex64(x.msr.tscAux),
							apicBase: hex64(x.msr.apicBase),
							pat: hex64(x.msr.pat),
							miscEnable: hex64(x.msr.miscEnable),
						},
					}
				: undefined,
		};
	}

	importState(state: {
		regs: number[];
		sregs: number[];
		segCache: SegmentReg[];
		dr: number[];
		eip: number;
		eflags: number;
		mmu: { cr0: number; cr2: number; cr3: number; cr4: number };
		gdtr: DescriptorTableReg;
		idtr: DescriptorTableReg;
		ldtr: SystemSegReg;
		tr: SystemSegReg;
		cpl: number;
		halted: boolean;
		terminated: boolean;
		exitCode: number;
		cycles: number;
		apicId?: number;
		cpuCount?: number;
		irqInhibit: boolean;
		msrs?: Array<[number, number, number]>;
		longMode64Active?: boolean;
		msrBank?: Record<string, string>;
		xcr0?: string;
		mxcsr?: number;
		simd?: {
			xmmBytes?: number[];
			stBytes?: number[];
			fcw?: number;
			fsw?: number;
			ftw?: number;
		};
		x87?: X87MmxState;
		ymm?: number[];
		ymmHi?: number[];
		x64?: {
			regs: string[];
			rip: string;
			rflags: string;
			cr0: string;
			cr2: string;
			cr3: string;
			cr4: string;
			cr8: string;
			dr: string[];
			gdtr: { base: string; limit: number };
			idtr: { base: string; limit: number };
			ldtr: { selector: number; base: string; limit: number };
			tr: { selector: number; base: string; limit: number };
			es: number;
			cs: number;
			ss: number;
			ds: number;
			fs: number;
			gs: number;
			cpl: number;
			halted: boolean;
			mxcsr: number;
			xcr0: string;
			tsc: string;
			xmm: number[];
			msr: Record<string, string>;
		};
	}): void {
		for (let i = 0; i < 8; i++) {
			this.regs[i] = (state.regs[i] ?? 0) >>> 0;
			this.dr[i] = (state.dr[i] ?? 0) >>> 0;
		}
		for (let i = 0; i < 6; i++) {
			this.sregs[i] = (state.sregs[i] ?? 0) & 0xFFFF;
			const seg = state.segCache[i];
			this.segCache[i] = seg
				? {
						selector: (seg.selector ?? this.sregs[i]) & 0xFFFF,
						base: seg.base >>> 0,
						limit: seg.limit >>> 0,
						access: seg.access & 0xFF,
						granularity: seg.granularity & 0xFF,
						is32: Boolean(seg.is32),
						isLong: Boolean(seg.isLong),
						dpl: (seg.dpl ?? ((seg.access >> 5) & 3)) & 3,
						present: seg.present !== undefined ? Boolean(seg.present) : (seg.access & 0x80) !== 0,
						type: (seg.type ?? (seg.access & 0x1F)) & 0x1F,
					}
				: makeRealModeSegment(this.sregs[i]);
		}
		this.eip = state.eip >>> 0;
		this.eflags = state.eflags >>> 0;
		this.mmu.importState(state.mmu);
		this.gdtr = { base: state.gdtr.base >>> 0, limit: state.gdtr.limit & 0xFFFF };
		this.idtr = { base: state.idtr.base >>> 0, limit: state.idtr.limit & 0xFFFF };
		this.ldtr = {
			selector: state.ldtr.selector & 0xFFFF,
			base: state.ldtr.base >>> 0,
			limit: state.ldtr.limit >>> 0,
			access: state.ldtr.access & 0xFF,
			type: (state.ldtr.type ?? (state.ldtr.access & 0x1F)) & 0x1F,
			present: state.ldtr.present !== undefined ? Boolean(state.ldtr.present) : (state.ldtr.access & 0x80) !== 0,
			is32: Boolean(state.ldtr.is32),
		};
		this.tr = {
			selector: state.tr.selector & 0xFFFF,
			base: state.tr.base >>> 0,
			limit: state.tr.limit >>> 0,
			access: state.tr.access & 0xFF,
			type: (state.tr.type ?? (state.tr.access & 0x1F)) & 0x1F,
			present: state.tr.present !== undefined ? Boolean(state.tr.present) : (state.tr.access & 0x80) !== 0,
			is32: Boolean(state.tr.is32),
		};
		this.cpl = state.cpl & 3;
		this.halted = Boolean(state.halted);
		this.idleHaltResume = false;
		this.terminated = Boolean(state.terminated);
		this.exitCode = state.exitCode | 0;
		this.cycles = state.cycles;
		if (typeof state.apicId === 'number') this.apicId = state.apicId & 0xFF;
		if (typeof state.cpuCount === 'number') this.cpuCount = Math.max(1, state.cpuCount & 0xFF);
		this.irqInhibit = Boolean(state.irqInhibit);
		this.segOverride = -1;
		this.repPrefix = 0;
		this.op32 = false;
		this.addr32 = false;
		this.inException = false;
		this.inDoubleFault = false;
		this.msrs.clear();
		if (state.msrs) {
			for (const [id, lo, hi] of state.msrs) {
				this.msrs.set(id >>> 0, { lo: lo >>> 0, hi: hi >>> 0 });
			}
		}
		this.codePageLinear = -1;
		this.fetchPtr = -1;
		this.fetchEndPtr = -1;
		this.lastX64Fault = null;
		const parseHex64 = (s: string | undefined, fallback = 0n): bigint =>
			s ? BigInt('0x' + s) : fallback;
		if (state.msrBank) {
			const mb = state.msrBank;
			this.msrBank.efer = parseHex64(mb.efer, this.msrBank.efer);
			this.msrBank.star = parseHex64(mb.star, 0n);
			this.msrBank.lstar = parseHex64(mb.lstar, 0n);
			this.msrBank.cstar = parseHex64(mb.cstar, 0n);
			this.msrBank.sfmask = parseHex64(mb.sfmask, 0n);
			this.msrBank.fsBase = parseHex64(mb.fsBase, 0n);
			this.msrBank.gsBase = parseHex64(mb.gsBase, 0n);
			this.msrBank.kernelGsBase = parseHex64(mb.kernelGsBase, 0n);
			this.msrBank.tscAux = parseHex64(mb.tscAux, 0n);
			this.msrBank.apicBase = parseHex64(mb.apicBase, this.msrBank.apicBase);
			this.msrBank.pat = parseHex64(mb.pat, this.msrBank.pat);
			this.msrBank.miscEnable = parseHex64(mb.miscEnable, this.msrBank.miscEnable);
			this.msrBank.xss = parseHex64(mb.xss, 0n);
		} else {
			// Clear stale EFER.LME / EFER.LMA and MSRs when restoring an older 32-bit snapshot.
			this.msrBank.reset();
		}
		if (state.xcr0) {
			this.xsaveState.xcr0 = parseHex64(state.xcr0, 1n);
		} else {
			this.xsaveState.xcr0 = 1n;
		}
		if (state.simd) {
			this.simd.xmmBytes.fill(0);
			if (state.simd.xmmBytes) {
				const len = Math.min(state.simd.xmmBytes.length, this.simd.xmmBytes.length);
				for (let i = 0; i < len; i++) {
					this.simd.xmmBytes[i] = state.simd.xmmBytes[i] & 0xFF;
				}
			}
			this.simd.stBytes.fill(0);
			if (state.simd.stBytes) {
				const len = Math.min(state.simd.stBytes.length, this.simd.stBytes.length);
				for (let i = 0; i < len; i++) {
					this.simd.stBytes[i] = state.simd.stBytes[i] & 0xFF;
				}
			}
			if (typeof state.simd.fcw === 'number') this.simd.fcw = state.simd.fcw & 0xFFFF;
			if (typeof state.simd.fsw === 'number') this.simd.fsw = state.simd.fsw & 0xFFFF;
			if (typeof state.simd.ftw === 'number') this.simd.ftw = state.simd.ftw & 0xFF;
		} else {
			this.simd.reset();
		}
		if (typeof state.mxcsr === 'number') this.simd.mxcsr = state.mxcsr >>> 0;
		if (state.x87) {
			this.x87.importState(state.x87);
		} else {
			this.x87.reset();
		}
		this.fpuControlWord = this.x87.cw & 0xFFFF;
		this.fpuStatusWord = this.x87.getStatusWord() & 0xFFFF;
		this.fpuTagWord = this.x87.tw & 0xFFFF;
		this.ymm.data.fill(0);
		if (state.ymm) {
			const len = Math.min(state.ymm.length, this.ymm.data.length);
			for (let i = 0; i < len; i++) this.ymm.data[i] = state.ymm[i] & 0xFF;
		}
		this.xsaveState.ymmHi.fill(0);
		if (state.ymmHi) {
			const len = Math.min(state.ymmHi.length, this.xsaveState.ymmHi.length);
			for (let i = 0; i < len; i++) this.xsaveState.ymmHi[i] = state.ymmHi[i] & 0xFF;
		}
		if (state.x64) {
			const sx = state.x64;
			const x = this.x64;
			for (let i = 0; i < 16; i++) {
				x.regs[i] = parseHex64(sx.regs[i], 0n);
			}
			x.rip = parseHex64(sx.rip, 0n);
			x.rflags = parseHex64(sx.rflags, 2n);
			x.cr0 = parseHex64(sx.cr0, 0n);
			x.cr2 = parseHex64(sx.cr2, 0n);
			x.cr3 = parseHex64(sx.cr3, 0n);
			x.cr4 = parseHex64(sx.cr4, 0n);
			x.cr8 = parseHex64(sx.cr8, 0n);
			for (let i = 0; i < 8; i++) {
				x.dr[i] = parseHex64(sx.dr?.[i], 0n);
			}
			x.gdtr = { base: parseHex64(sx.gdtr.base, 0n), limit: sx.gdtr.limit & 0xFFFF };
			x.idtr = { base: parseHex64(sx.idtr.base, 0n), limit: sx.idtr.limit & 0xFFFF };
			x.ldtr = { selector: sx.ldtr.selector & 0xFFFF, base: parseHex64(sx.ldtr.base, 0n), limit: sx.ldtr.limit >>> 0 };
			x.tr = { selector: sx.tr.selector & 0xFFFF, base: parseHex64(sx.tr.base, 0n), limit: sx.tr.limit >>> 0 };
			x.es = sx.es & 0xFFFF;
			x.cs = sx.cs & 0xFFFF;
			x.ss = sx.ss & 0xFFFF;
			x.ds = sx.ds & 0xFFFF;
			x.fs = sx.fs & 0xFFFF;
			x.gs = sx.gs & 0xFFFF;
			x.cpl = sx.cpl & 3;
			x.halted = Boolean(sx.halted);
			x.mxcsr = sx.mxcsr >>> 0;
			x.xcr0 = parseHex64(sx.xcr0, 1n);
			x.tsc = parseHex64(sx.tsc, 0n);
			if (sx.xmm) {
				for (let i = 0; i < Math.min(sx.xmm.length, x.xmm.length); i++) {
					x.xmm[i] = sx.xmm[i] & 0xFF;
				}
			}
			if (sx.msr) {
				x.msr.efer = parseHex64(sx.msr.efer, 0n);
				x.msr.star = parseHex64(sx.msr.star, 0n);
				x.msr.lstar = parseHex64(sx.msr.lstar, 0n);
				x.msr.cstar = parseHex64(sx.msr.cstar, 0n);
				x.msr.fmask = parseHex64(sx.msr.fmask, 0n);
				x.msr.fsBase = parseHex64(sx.msr.fsBase, 0n);
				x.msr.gsBase = parseHex64(sx.msr.gsBase, 0n);
				x.msr.kernelGsBase = parseHex64(sx.msr.kernelGsBase, 0n);
				x.msr.tscAux = parseHex64(sx.msr.tscAux, 0n);
				x.msr.apicBase = parseHex64(sx.msr.apicBase, x.msr.apicBase);
				x.msr.pat = parseHex64(sx.msr.pat, x.msr.pat);
				x.msr.miscEnable = parseHex64(sx.msr.miscEnable, x.msr.miscEnable);
			}
			x.syncMmu();
			x.mmu.flushTlb(true);
		}
		this.longMode64Active = Boolean(state.longMode64Active && state.x64);
		this.syncLongModeState();
		this.jit.clearCache();
		this.x64.jit.clearCache();
		if (!this.isAp) {
			this.memory.clearJitCodePages();
		}
	}

	// Control register accessors (kept synchronized with X86Mmu)
	get cr0(): number { return this.mmu.cr0; }
	set cr0(v: number) { this.mmu.setCr0(v); this.syncLongModeState(); }
	get cr2(): number { return this.mmu.cr2; }
	set cr2(v: number) { this.mmu.cr2 = v >>> 0; }
	get cr3(): number { return this.mmu.cr3; }
	set cr3(v: number) { this.mmu.setCr3(v); }
	get cr4(): number { return this.mmu.cr4; }
	set cr4(v: number) { this.mmu.setCr4(v); this.syncLongModeState(); }

	get pmode(): boolean { return (this.mmu.cr0 & CR0_PE) !== 0; }
	get v86(): boolean { return this.pmode && (this.eflags & FLAG_VM) !== 0; }

	// 16-bit IP / FLAGS compatibility accessors
	get ip(): number { return this.eip & 0xFFFF; }
	set ip(v: number) {
		this.fetchPtr = -1;
		this.fetchEndPtr = -1;
		this.eip = this.pmode
			? ((this.eip & 0xFFFF0000) | (v & 0xFFFF)) >>> 0
			: (v & 0xFFFF);
	}

	get flags(): number { return this.eflags & 0xFFFF; }
	set flags(v: number) {
		this.eflags = ((this.eflags & 0xFFFF0000) | ((v & FLAGS_MASK_16) | FLAGS_FIXED_ON)) >>> 0;
	}

	// 32-bit register accessors
	get eax(): number { return this.regs[REG_EAX] >>> 0; }
	set eax(v: number) { this.regs[REG_EAX] = v >>> 0; }
	get ecx(): number { return this.regs[REG_ECX] >>> 0; }
	set ecx(v: number) { this.regs[REG_ECX] = v >>> 0; }
	get edx(): number { return this.regs[REG_EDX] >>> 0; }
	set edx(v: number) { this.regs[REG_EDX] = v >>> 0; }
	get ebx(): number { return this.regs[REG_EBX] >>> 0; }
	set ebx(v: number) { this.regs[REG_EBX] = v >>> 0; }
	get esp(): number { return this.regs[REG_ESP] >>> 0; }
	set esp(v: number) { this.regs[REG_ESP] = v >>> 0; }
	get ebp(): number { return this.regs[REG_EBP] >>> 0; }
	set ebp(v: number) { this.regs[REG_EBP] = v >>> 0; }
	get esi(): number { return this.regs[REG_ESI] >>> 0; }
	set esi(v: number) { this.regs[REG_ESI] = v >>> 0; }
	get edi(): number { return this.regs[REG_EDI] >>> 0; }
	set edi(v: number) { this.regs[REG_EDI] = v >>> 0; }

	// 16-bit register accessors (preserve upper 16 bits of 32-bit GPR)
	get ax(): number { return this.regs[REG_AX] & 0xFFFF; }
	set ax(v: number) { this.regs[REG_AX] = (this.regs[REG_AX] & 0xFFFF0000) | (v & 0xFFFF); }
	get cx(): number { return this.regs[REG_CX] & 0xFFFF; }
	set cx(v: number) { this.regs[REG_CX] = (this.regs[REG_CX] & 0xFFFF0000) | (v & 0xFFFF); }
	get dx(): number { return this.regs[REG_DX] & 0xFFFF; }
	set dx(v: number) { this.regs[REG_DX] = (this.regs[REG_DX] & 0xFFFF0000) | (v & 0xFFFF); }
	get bx(): number { return this.regs[REG_BX] & 0xFFFF; }
	set bx(v: number) { this.regs[REG_BX] = (this.regs[REG_BX] & 0xFFFF0000) | (v & 0xFFFF); }
	get sp(): number { return this.regs[REG_SP] & 0xFFFF; }
	set sp(v: number) { this.regs[REG_SP] = (this.regs[REG_SP] & 0xFFFF0000) | (v & 0xFFFF); }
	get bp(): number { return this.regs[REG_BP] & 0xFFFF; }
	set bp(v: number) { this.regs[REG_BP] = (this.regs[REG_BP] & 0xFFFF0000) | (v & 0xFFFF); }
	get si(): number { return this.regs[REG_SI] & 0xFFFF; }
	set si(v: number) { this.regs[REG_SI] = (this.regs[REG_SI] & 0xFFFF0000) | (v & 0xFFFF); }
	get di(): number { return this.regs[REG_DI] & 0xFFFF; }
	set di(v: number) { this.regs[REG_DI] = (this.regs[REG_DI] & 0xFFFF0000) | (v & 0xFFFF); }

	// 8-bit register accessors (preserve upper bits)
	get al(): number { return this.regs[REG_AX] & 0xFF; }
	set al(v: number) { this.regs[REG_AX] = (this.regs[REG_AX] & 0xFFFFFF00) | (v & 0xFF); }
	get ah(): number { return (this.regs[REG_AX] >>> 8) & 0xFF; }
	set ah(v: number) { this.regs[REG_AX] = (this.regs[REG_AX] & 0xFFFF00FF) | ((v & 0xFF) << 8); }
	get cl(): number { return this.regs[REG_CX] & 0xFF; }
	set cl(v: number) { this.regs[REG_CX] = (this.regs[REG_CX] & 0xFFFFFF00) | (v & 0xFF); }
	get ch(): number { return (this.regs[REG_CX] >>> 8) & 0xFF; }
	set ch(v: number) { this.regs[REG_CX] = (this.regs[REG_CX] & 0xFFFF00FF) | ((v & 0xFF) << 8); }
	get dl(): number { return this.regs[REG_DX] & 0xFF; }
	set dl(v: number) { this.regs[REG_DX] = (this.regs[REG_DX] & 0xFFFFFF00) | (v & 0xFF); }
	get dh(): number { return (this.regs[REG_DX] >>> 8) & 0xFF; }
	set dh(v: number) { this.regs[REG_DX] = (this.regs[REG_DX] & 0xFFFF00FF) | ((v & 0xFF) << 8); }
	get bl(): number { return this.regs[REG_BX] & 0xFF; }
	set bl(v: number) { this.regs[REG_BX] = (this.regs[REG_BX] & 0xFFFFFF00) | (v & 0xFF); }
	get bh(): number { return (this.regs[REG_BX] >>> 8) & 0xFF; }
	set bh(v: number) { this.regs[REG_BX] = (this.regs[REG_BX] & 0xFFFF00FF) | ((v & 0xFF) << 8); }

	// Segment register accessors
	get es(): number { return this.sregs[SREG_ES]; }
	set es(v: number) { this.setSegDirect(SREG_ES, v); }
	get cs(): number { return this.sregs[SREG_CS]; }
	set cs(v: number) { this.setSegDirect(SREG_CS, v); }
	get ss(): number { return this.sregs[SREG_SS]; }
	set ss(v: number) { this.setSegDirect(SREG_SS, v); }
	get ds(): number { return this.sregs[SREG_DS]; }
	set ds(v: number) { this.setSegDirect(SREG_DS, v); }
	get fs(): number { return this.sregs[SREG_FS]; }
	set fs(v: number) { this.setSegDirect(SREG_FS, v); }
	get gs(): number { return this.sregs[SREG_GS]; }
	set gs(v: number) { this.setSegDirect(SREG_GS, v); }

	private setSegDirect(idx: number, v: number): void {
		const sel = v & 0xFFFF;
		this.sregs[idx] = sel;
		if (!this.pmode) {
			this.segCache[idx].selector = sel;
			this.segCache[idx].base = (sel << 4) >>> 0;
		}
		if (idx === SREG_CS) {
			this.codePageLinear = -1;
			this.fetchPtr = -1;
			this.fetchEndPtr = -1;
		}
	}

	setSegmentCache(segIdx: number, desc: SegmentReg): void {
		this.segCache[segIdx] = desc;
		this.sregs[segIdx] = desc.selector & 0xFFFF;
		if (segIdx === SREG_CS) {
			this.codePageLinear = -1;
			this.fetchPtr = -1;
			this.fetchEndPtr = -1;
		}
	}

	getDescriptorMemory(): DescriptorMemory {
		return this.descMem;
	}

	private loadSegReg(segIdx: number, sel: number): void {
		const desc = loadDataSegment(
			this.descMem,
			sel,
			this.cpl,
			this.pmode,
			this.v86,
			this.gdtr,
			this.ldtr,
			segIdx === SREG_SS,
			this.segCache[segIdx],
		);
		this.setSegmentCache(segIdx, desc);
	}

	private segBase(segIdx: number): number {
		if (!this.pmode) {
			const sel = this.sregs[segIdx];
			if (this.segCache[segIdx].selector !== sel) {
				this.segCache[segIdx].selector = sel;
				this.segCache[segIdx].base = (sel << 4) >>> 0;
			}
			return this.segCache[segIdx].base;
		}
		if (this.v86) {
			return (this.sregs[segIdx] << 4) >>> 0;
		}
		return this.segCache[segIdx].base;
	}

	private linearAddr(segIdx: number, offset: number): number {
		return (this.segBase(segIdx) + (offset >>> 0)) >>> 0;
	}

	private readMem8(segIdx: number, off: number): number {
		const mmu = this.mmu;
		if ((mmu.cr0 & CR0_PE) === 0) {
			const sel = this.sregs[segIdx];
			const cache = this.segCache[segIdx];
			if (cache.selector !== sel) {
				cache.selector = sel;
				cache.base = (sel << 4) >>> 0;
			}
			const effOff = off >>> 0;
			if (effOff > cache.limit) {
				throw new CpuException(EXC_GP, 0);
			}
			return this.memory.readPhysFast8((cache.base + effOff) >>> 0);
		}
		if ((this.eflags & FLAG_VM) !== 0) {
			return mmu.readLinear8((((this.sregs[segIdx] << 4) + (off & 0xFFFF)) >>> 0), true);
		}
		const seg = this.segCache[segIdx];
		if (!seg.present) {
			throw new CpuException(EXC_GP, 0);
		}
		const lin = (seg.base + (off >>> 0)) >>> 0;
		const isUser = this.cpl === 3;
		if (mmu.pagingActive) {
			const vpn = lin >>> 12;
			const slot = vpn & 0xFFF;
			if (this.tlbTag[slot] === vpn) {
				const flags = this.tlbFlags[slot];
				if (
					(flags & TLB_FLAG_DIRECT_RAM) !== 0 &&
					(!isUser || (flags & TLB_FLAG_USER) !== 0) &&
					this.memory.a20Enabled
				) {
					return this.ram[(this.tlbPhys[slot] | (lin & 0xFFF)) >>> 0];
				}
			}
		}
		return mmu.readLinear8(lin, isUser);
	}

	private writeMem8(segIdx: number, off: number, val: number): void {
		const mmu = this.mmu;
		if ((mmu.cr0 & CR0_PE) === 0) {
			const sel = this.sregs[segIdx];
			const cache = this.segCache[segIdx];
			if (cache.selector !== sel) {
				cache.selector = sel;
				cache.base = (sel << 4) >>> 0;
			}
			const effOff = off >>> 0;
			if (effOff > cache.limit) {
				throw new CpuException(EXC_GP, 0);
			}
			this.memory.writePhysFast8((cache.base + effOff) >>> 0, val & 0xFF);
			return;
		}
		if ((this.eflags & FLAG_VM) !== 0) {
			mmu.writeLinear8((((this.sregs[segIdx] << 4) + (off & 0xFFFF)) >>> 0), val & 0xFF, true);
			return;
		}
		const seg = this.segCache[segIdx];
		if (!seg.present || !isWritableSegment(seg)) {
			throw new CpuException(EXC_GP, 0);
		}
		const lin = (seg.base + (off >>> 0)) >>> 0;
		const isUser = this.cpl === 3;
		if (mmu.pagingActive) {
			const vpn = lin >>> 12;
			const slot = vpn & 0xFFF;
			if (this.tlbTag[slot] === vpn) {
				const flags = this.tlbFlags[slot];
				if (
					(flags & (TLB_FLAG_DIRECT_RAM | TLB_FLAG_DIRTY)) === (TLB_FLAG_DIRECT_RAM | TLB_FLAG_DIRTY) &&
					(!isUser || (flags & TLB_FLAG_USER) !== 0) &&
					((flags & TLB_FLAG_WRITABLE) !== 0 || (!isUser && !mmu.wpActive)) &&
					this.memory.a20Enabled
				) {
					const phys = (this.tlbPhys[slot] | (lin & 0xFFF)) >>> 0;
					if (this.jitCodePages[phys >>> 12] === 0) {
						this.ram[phys] = val & 0xFF;
						return;
					}
				}
			}
		}
		mmu.writeLinear8(lin, val & 0xFF, isUser);
	}

	private readMem16(segIdx: number, off: number): number {
		const mmu = this.mmu;
		if ((mmu.cr0 & CR0_PE) === 0) {
			const sel = this.sregs[segIdx];
			const cache = this.segCache[segIdx];
			if (cache.selector !== sel) {
				cache.selector = sel;
				cache.base = (sel << 4) >>> 0;
			}
			const effOff = off >>> 0;
			if (effOff > cache.limit) {
				throw new CpuException(EXC_GP, 0);
			}
			if (cache.limit <= 0xFFFF && effOff === 0xFFFF) {
				return this.memory.readPhysFast8((cache.base + 0xFFFF) >>> 0) |
					(this.memory.readPhysFast8(cache.base) << 8);
			}
			return this.memory.readPhysFast16((cache.base + effOff) >>> 0);
		}
		if ((this.eflags & FLAG_VM) !== 0) {
			return mmu.readLinear16((((this.sregs[segIdx] << 4) + (off & 0xFFFF)) >>> 0), true);
		}
		const seg = this.segCache[segIdx];
		if (!seg.present) {
			throw new CpuException(EXC_GP, 0);
		}
		const lin = (seg.base + (off >>> 0)) >>> 0;
		const isUser = this.cpl === 3;
		const pageOff = lin & 0xFFF;
		if (mmu.pagingActive && pageOff <= 0xFFE) {
			const vpn = lin >>> 12;
			const slot = vpn & 0xFFF;
			if (this.tlbTag[slot] === vpn) {
				const flags = this.tlbFlags[slot];
				if (
					(flags & TLB_FLAG_DIRECT_RAM) !== 0 &&
					(!isUser || (flags & TLB_FLAG_USER) !== 0) &&
					this.memory.a20Enabled
				) {
					const phys = (this.tlbPhys[slot] | pageOff) >>> 0;
					return (phys & 1) === 0 ? this.ram16[phys >>> 1] : this.ramView.getUint16(phys, true);
				}
			}
		}
		return mmu.readLinear16(lin, isUser);
	}

	private writeMem16(segIdx: number, off: number, val: number): void {
		const mmu = this.mmu;
		if ((mmu.cr0 & CR0_PE) === 0) {
			const sel = this.sregs[segIdx];
			const cache = this.segCache[segIdx];
			if (cache.selector !== sel) {
				cache.selector = sel;
				cache.base = (sel << 4) >>> 0;
			}
			const effOff = off >>> 0;
			if (effOff > cache.limit) {
				throw new CpuException(EXC_GP, 0);
			}
			if (cache.limit <= 0xFFFF && effOff === 0xFFFF) {
				this.memory.writePhysFast8((cache.base + 0xFFFF) >>> 0, val & 0xFF);
				this.memory.writePhysFast8(cache.base, (val >> 8) & 0xFF);
				return;
			}
			this.memory.writePhysFast16((cache.base + effOff) >>> 0, val & 0xFFFF);
			return;
		}
		if ((this.eflags & FLAG_VM) !== 0) {
			mmu.writeLinear16((((this.sregs[segIdx] << 4) + (off & 0xFFFF)) >>> 0), val & 0xFFFF, true);
			return;
		}
		const seg = this.segCache[segIdx];
		if (!seg.present || !isWritableSegment(seg)) {
			throw new CpuException(EXC_GP, 0);
		}
		const lin = (seg.base + (off >>> 0)) >>> 0;
		const isUser = this.cpl === 3;
		const pageOff = lin & 0xFFF;
		if (mmu.pagingActive && pageOff <= 0xFFE) {
			const vpn = lin >>> 12;
			const slot = vpn & 0xFFF;
			if (this.tlbTag[slot] === vpn) {
				const flags = this.tlbFlags[slot];
				if (
					(flags & (TLB_FLAG_DIRECT_RAM | TLB_FLAG_DIRTY)) === (TLB_FLAG_DIRECT_RAM | TLB_FLAG_DIRTY) &&
					(!isUser || (flags & TLB_FLAG_USER) !== 0) &&
					((flags & TLB_FLAG_WRITABLE) !== 0 || (!isUser && !mmu.wpActive)) &&
					this.memory.a20Enabled
				) {
					const phys = (this.tlbPhys[slot] | pageOff) >>> 0;
					if (this.jitCodePages[phys >>> 12] === 0) {
						if ((phys & 1) === 0) this.ram16[phys >>> 1] = val;
						else this.ramView.setUint16(phys, val, true);
						return;
					}
				}
			}
		}
		mmu.writeLinear16(lin, val & 0xFFFF, isUser);
	}

	private readMem32(segIdx: number, off: number): number {
		const mmu = this.mmu;
		if ((mmu.cr0 & CR0_PE) === 0) {
			const sel = this.sregs[segIdx];
			const cache = this.segCache[segIdx];
			if (cache.selector !== sel) {
				cache.selector = sel;
				cache.base = (sel << 4) >>> 0;
			}
			const effOff = off >>> 0;
			if (effOff > cache.limit) {
				throw new CpuException(EXC_GP, 0);
			}
			if (cache.limit <= 0xFFFF && effOff > 0xFFFC) {
				const lo = this.readMem16(segIdx, effOff);
				const hi = this.readMem16(segIdx, (effOff + 2) & 0xFFFF);
				return (lo | (hi << 16)) >>> 0;
			}
			return this.memory.readPhysFast32((cache.base + effOff) >>> 0);
		}
		if ((this.eflags & FLAG_VM) !== 0) {
			return mmu.readLinear32((((this.sregs[segIdx] << 4) + (off & 0xFFFF)) >>> 0), true);
		}
		const seg = this.segCache[segIdx];
		if (!seg.present) {
			throw new CpuException(EXC_GP, 0);
		}
		const lin = (seg.base + (off >>> 0)) >>> 0;
		const isUser = this.cpl === 3;
		const pageOff = lin & 0xFFF;
		if (mmu.pagingActive && pageOff <= 0xFFC) {
			const vpn = lin >>> 12;
			const slot = vpn & 0xFFF;
			if (this.tlbTag[slot] === vpn) {
				const flags = this.tlbFlags[slot];
				if (
					(flags & TLB_FLAG_DIRECT_RAM) !== 0 &&
					(!isUser || (flags & TLB_FLAG_USER) !== 0) &&
					this.memory.a20Enabled
				) {
					const phys = (this.tlbPhys[slot] | pageOff) >>> 0;
					return (phys & 3) === 0 ? this.ram32[phys >>> 2] : this.ramView.getUint32(phys, true);
				}
			}
		}
		return mmu.readLinear32(lin, isUser);
	}

	private writeMem32(segIdx: number, off: number, val: number): void {
		const mmu = this.mmu;
		if ((mmu.cr0 & CR0_PE) === 0) {
			const sel = this.sregs[segIdx];
			const cache = this.segCache[segIdx];
			if (cache.selector !== sel) {
				cache.selector = sel;
				cache.base = (sel << 4) >>> 0;
			}
			const effOff = off >>> 0;
			if (effOff > cache.limit) {
				throw new CpuException(EXC_GP, 0);
			}
			if (cache.limit <= 0xFFFF && effOff > 0xFFFC) {
				this.writeMem16(segIdx, effOff, val & 0xFFFF);
				this.writeMem16(segIdx, (effOff + 2) & 0xFFFF, (val >>> 16) & 0xFFFF);
				return;
			}
			this.memory.writePhysFast32((cache.base + effOff) >>> 0, val >>> 0);
			return;
		}
		if ((this.eflags & FLAG_VM) !== 0) {
			mmu.writeLinear32((((this.sregs[segIdx] << 4) + (off & 0xFFFF)) >>> 0), val >>> 0, true);
			return;
		}
		const seg = this.segCache[segIdx];
		if (!seg.present || !isWritableSegment(seg)) {
			throw new CpuException(EXC_GP, 0);
		}
		const lin = (seg.base + (off >>> 0)) >>> 0;
		const isUser = this.cpl === 3;
		const pageOff = lin & 0xFFF;
		if (mmu.pagingActive && pageOff <= 0xFFC) {
			const vpn = lin >>> 12;
			const slot = vpn & 0xFFF;
			if (this.tlbTag[slot] === vpn) {
				const flags = this.tlbFlags[slot];
				if (
					(flags & (TLB_FLAG_DIRECT_RAM | TLB_FLAG_DIRTY)) === (TLB_FLAG_DIRECT_RAM | TLB_FLAG_DIRTY) &&
					(!isUser || (flags & TLB_FLAG_USER) !== 0) &&
					((flags & TLB_FLAG_WRITABLE) !== 0 || (!isUser && !mmu.wpActive)) &&
					this.memory.a20Enabled
				) {
					const phys = (this.tlbPhys[slot] | pageOff) >>> 0;
					if (this.jitCodePages[phys >>> 12] === 0) {
						if ((phys & 3) === 0) this.ram32[phys >>> 2] = val >>> 0;
						else this.ramView.setUint32(phys, val >>> 0, true);
						return;
					}
				}
			}
		}
		mmu.writeLinear32(lin, val >>> 0, isUser);
	}

	getReg8(idx: number): number {
		const r = this.regs[idx & 3];
		return (idx & 4) ? (r >>> 8) & 0xFF : r & 0xFF;
	}

	setReg8(idx: number, val: number): void {
		const rIdx = idx & 3;
		if (idx & 4) {
			this.regs[rIdx] = (this.regs[rIdx] & 0xFFFF00FF) | ((val & 0xFF) << 8);
		} else {
			this.regs[rIdx] = (this.regs[rIdx] & 0xFFFFFF00) | (val & 0xFF);
		}
	}

	private getReg16(idx: number): number {
		return this.regs[idx & 7] & 0xFFFF;
	}

	private setReg16(idx: number, val: number): void {
		const i = idx & 7;
		this.regs[i] = (this.regs[i] & 0xFFFF0000) | (val & 0xFFFF);
	}

	private getRegOp(idx: number): number {
		return this.op32 ? (this.regs[idx & 7] >>> 0) : (this.regs[idx & 7] & 0xFFFF);
	}

	private setRegOp(idx: number, val: number): void {
		const i = idx & 7;
		if (this.op32) {
			this.regs[i] = val >>> 0;
		} else {
			this.regs[i] = (this.regs[i] & 0xFFFF0000) | (val & 0xFFFF);
		}
	}

	getFlag(mask: number): boolean {
		return (this.eflags & mask) !== 0;
	}

	setFlag(mask: number, on: boolean): void {
		if (on) this.eflags = (this.eflags | mask) >>> 0;
		else this.eflags = (this.eflags & ~mask) >>> 0;
		this.eflags = ((this.eflags & EFLAGS_MASK) | FLAGS_FIXED_ON) >>> 0;
	}

	// Modify CF/ZF on the interrupt stack frame (SS:SP+4) so it survives IRET (DOSBox CALLBACK_SCF/SZF).
	setInterruptCarry(cf: boolean): void {
		this.setFlag(FLAG_CF, cf);
		const flagsOff = (this.sp + 4) & 0xFFFF;
		let stacked = this.memory.readSeg16(this.sregs[SREG_SS], flagsOff);
		if (cf) stacked |= FLAG_CF;
		else stacked &= ~FLAG_CF;
		this.memory.writeSeg16(this.sregs[SREG_SS], flagsOff, stacked);
	}

	setInterruptZero(zf: boolean): void {
		this.setFlag(FLAG_ZF, zf);
		const flagsOff = (this.sp + 4) & 0xFFFF;
		let stacked = this.memory.readSeg16(this.sregs[SREG_SS], flagsOff);
		if (zf) stacked |= FLAG_ZF;
		else stacked &= ~FLAG_ZF;
		this.memory.writeSeg16(this.sregs[SREG_SS], flagsOff, stacked);
	}

	private isStack32(): boolean {
		return this.pmode && !this.v86 && this.segCache[SREG_SS].is32;
	}

	private getStackPtr(): number {
		return this.isStack32() ? (this.regs[REG_ESP] >>> 0) : (this.regs[REG_ESP] & 0xFFFF);
	}

	private setStackPtr(v: number): void {
		if (this.isStack32()) {
			this.regs[REG_ESP] = v >>> 0;
		} else {
			this.regs[REG_ESP] = (this.regs[REG_ESP] & 0xFFFF0000) | (v & 0xFFFF);
		}
	}

	push16(val: number): void {
		const nextSp = this.isStack32()
			? ((this.regs[REG_ESP] - 2) >>> 0)
			: ((this.regs[REG_ESP] - 2) & 0xFFFF);
		this.writeMem16(SREG_SS, nextSp, val & 0xFFFF);
		this.setStackPtr(nextSp);
	}

	pop16(): number {
		const curSp = this.getStackPtr();
		const v = this.readMem16(SREG_SS, curSp);
		this.setStackPtr(this.isStack32() ? ((curSp + 2) >>> 0) : ((curSp + 2) & 0xFFFF));
		return v;
	}

	push32(val: number): void {
		const nextSp = this.isStack32()
			? ((this.regs[REG_ESP] - 4) >>> 0)
			: ((this.regs[REG_ESP] - 4) & 0xFFFF);
		this.writeMem32(SREG_SS, nextSp, val >>> 0);
		this.setStackPtr(nextSp);
	}

	pop32(): number {
		const curSp = this.getStackPtr();
		const v = this.readMem32(SREG_SS, curSp);
		this.setStackPtr(this.isStack32() ? ((curSp + 4) >>> 0) : ((curSp + 4) & 0xFFFF));
		return v;
	}

	private pushOp(val: number): void {
		if (this.op32) this.push32(val);
		else this.push16(val);
	}

	private popOp(): number {
		return this.op32 ? this.pop32() : this.pop16();
	}

	// a near branch target takes the operand size: a 0x66 prefixed jump, call or ret in 32-bit
	// code truncates EIP to 16 bits
	private maskIp(v: number): number {
		if (this.pmode && !this.v86 && this.op32) {
			return v >>> 0;
		}
		return v & 0xFFFF;
	}

	private fetch8Slow(curIp: number): number {
		const pm = (this.mmu.cr0 & CR0_PE) !== 0;
		const v86 = pm && (this.eflags & FLAG_VM) !== 0;
		const isUser = v86 || this.cpl === 3;
		const csIs32 = pm && !v86 && this.segCache[SREG_CS].is32;
		const csSel = this.sregs[SREG_CS];
		let csBase: number;
		if (!pm) {
			const cache = this.segCache[SREG_CS];
			if (cache.selector !== csSel) {
				cache.selector = csSel;
				cache.base = (csSel << 4) >>> 0;
			}
			csBase = cache.base;
		} else if (v86) {
			csBase = (csSel << 4) >>> 0;
		} else {
			if (!this.segCache[SREG_CS].present) {
				throw new CpuException(EXC_GP, 0);
			}
			csBase = this.segCache[SREG_CS].base;
		}

		const effIp = csIs32 ? (curIp >>> 0) : (curIp & 0xFFFF);
		const lin = (csBase + effIp) >>> 0;
		const linPage = (lin & 0xFFFFF000) >>> 0;
		let physPage: number;
		try {
			physPage = this.mmu.translateCodePage(linPage, isUser);
		} catch (err) {
			// the walk ran on the page base, but cr2 must hold the faulting fetch address
			if (err instanceof CpuException && err.vector === EXC_PF) {
				throw new CpuException(EXC_PF, err.errorCode, lin);
			}
			throw err;
		}
		if (physPage >= 0) {
			this.codePageLinear = linPage;
			this.codePagePhys = physPage;
			this.codePageTlbEpoch = this.mmu.tlbEpoch;
			this.codePageCsSel = csSel;
			this.codePageCsBase = csBase;
			this.codePagePmode = pm;
			this.codePageV86 = v86;
			this.codePageIsUser = isUser;
			this.codePageCsIs32 = csIs32;
			const v = this.ram[physPage + (lin & 0xFFF)];
			this.eip = csIs32 ? ((curIp + 1) >>> 0) : ((curIp + 1) & 0xFFFF);
			return v;
		}

		const v = this.readMem8(SREG_CS, curIp);
		this.eip = csIs32 ? ((curIp + 1) >>> 0) : ((curIp + 1) & 0xFFFF);
		return v;
	}

	private syncEipFromFetch(): void {
		if (this.fetchPtr >= 0) {
			this.eip = (this.fetchBaseEip + (this.fetchPtr - this.fetchStartPtr)) >>> 0;
			this.fetchPtr = -1;
			this.fetchEndPtr = -1;
		}
	}

	private branchRel(disp: number): void {
		if (this.fetchPtr >= 0 && this.op32) {
			const curIp = (this.fetchBaseEip + (this.fetchPtr - this.fetchStartPtr)) >>> 0;
			const target = (curIp + disp) >>> 0;
			const pageOff = (target - this.fetchBaseEip) >>> 0;
			if (pageOff < 0x1000) {
				this.fetchPtr = this.fetchStartPtr + pageOff;
				return;
			}
			this.fetchPtr = -1;
			this.fetchEndPtr = -1;
			this.eip = target;
			return;
		}
		this.syncEipFromFetch();
		this.eip = this.maskIp(this.eip + disp);
	}

	private fetch8(): number {
		if (this.fetchPtr < this.fetchEndPtr) {
			return this.ram[this.fetchPtr++];
		}
		this.syncEipFromFetch();
		const curIp = this.eip;
		const pm = (this.mmu.cr0 & CR0_PE) !== 0;
		if (
			this.codePageLinear >= 0 &&
			this.mmu.tlbEpoch === this.codePageTlbEpoch &&
			pm === this.codePagePmode
		) {
			if (!pm) {
				if (this.sregs[SREG_CS] === this.codePageCsSel && this.segCache[SREG_CS].base === this.codePageCsBase) {
					const lin = (this.codePageCsBase + (curIp & 0xFFFF)) >>> 0;
					if (((lin & 0xFFFFF000) >>> 0) === this.codePageLinear) {
						this.eip = (curIp + 1) & 0xFFFF;
						return this.ram[this.codePagePhys + (lin & 0xFFF)];
					}
				}
			} else {
				const v86 = (this.eflags & FLAG_VM) !== 0;
				if (v86 === this.codePageV86 && (v86 || (this.cpl === 3) === this.codePageIsUser)) {
					const csBase = v86 ? ((this.sregs[SREG_CS] << 4) >>> 0) : this.segCache[SREG_CS].base;
					const lin = (csBase + curIp) >>> 0;
					if (((lin & 0xFFFFF000) >>> 0) === this.codePageLinear) {
						this.eip = this.codePageCsIs32 ? ((curIp + 1) >>> 0) : ((curIp + 1) & 0xFFFF);
						return this.ram[this.codePagePhys + (lin & 0xFFF)];
					}
				}
			}
		}
		return this.fetch8Slow(curIp);
	}

	private fetch16(): number {
		if (this.fetchPtr + 1 < this.fetchEndPtr) {
			const p = this.fetchPtr;
			this.fetchPtr = p + 2;
			return (p & 1) === 0 ? this.ram16[p >>> 1] : this.ramView.getUint16(p, true);
		}
		this.syncEipFromFetch();
		const curIp = this.eip;
		const pm = (this.mmu.cr0 & CR0_PE) !== 0;
		if (
			this.codePageLinear >= 0 &&
			this.mmu.tlbEpoch === this.codePageTlbEpoch &&
			pm === this.codePagePmode
		) {
			if (!pm) {
				if (this.sregs[SREG_CS] === this.codePageCsSel && this.segCache[SREG_CS].base === this.codePageCsBase && curIp <= 0xFFFE) {
					const lin = (this.codePageCsBase + curIp) >>> 0;
					const off = lin & 0xFFF;
					if (off <= 0xFFE && ((lin & 0xFFFFF000) >>> 0) === this.codePageLinear) {
						this.eip = (curIp + 2) & 0xFFFF;
						return this.ramView.getUint16(this.codePagePhys + off, true);
					}
				}
			} else {
				const v86 = (this.eflags & FLAG_VM) !== 0;
				if (
					v86 === this.codePageV86 &&
					(v86 || (this.cpl === 3) === this.codePageIsUser) &&
					(this.codePageCsIs32 || curIp <= 0xFFFE)
				) {
					const csBase = v86 ? ((this.sregs[SREG_CS] << 4) >>> 0) : this.segCache[SREG_CS].base;
					const lin = (csBase + curIp) >>> 0;
					const off = lin & 0xFFF;
					if (off <= 0xFFE && ((lin & 0xFFFFF000) >>> 0) === this.codePageLinear) {
						this.eip = this.codePageCsIs32 ? ((curIp + 2) >>> 0) : ((curIp + 2) & 0xFFFF);
						return this.ramView.getUint16(this.codePagePhys + off, true);
					}
				}
			}
		}
		const lo = this.fetch8();
		const hi = this.fetch8();
		return lo | (hi << 8);
	}

	private fetch32(): number {
		if (this.fetchPtr + 3 < this.fetchEndPtr) {
			const p = this.fetchPtr;
			this.fetchPtr = p + 4;
			return (p & 3) === 0 ? this.ram32[p >>> 2] : this.ramView.getUint32(p, true);
		}
		this.syncEipFromFetch();
		const curIp = this.eip;
		const pm = (this.mmu.cr0 & CR0_PE) !== 0;
		if (
			this.codePageLinear >= 0 &&
			this.mmu.tlbEpoch === this.codePageTlbEpoch &&
			pm === this.codePagePmode
		) {
			if (!pm) {
				if (this.sregs[SREG_CS] === this.codePageCsSel && this.segCache[SREG_CS].base === this.codePageCsBase && curIp <= 0xFFFC) {
					const lin = (this.codePageCsBase + curIp) >>> 0;
					const off = lin & 0xFFF;
					if (off <= 0xFFC && ((lin & 0xFFFFF000) >>> 0) === this.codePageLinear) {
						this.eip = (curIp + 4) & 0xFFFF;
						return this.ramView.getUint32(this.codePagePhys + off, true);
					}
				}
			} else {
				const v86 = (this.eflags & FLAG_VM) !== 0;
				if (
					v86 === this.codePageV86 &&
					(v86 || (this.cpl === 3) === this.codePageIsUser) &&
					(this.codePageCsIs32 || curIp <= 0xFFFC)
				) {
					const csBase = v86 ? ((this.sregs[SREG_CS] << 4) >>> 0) : this.segCache[SREG_CS].base;
					const lin = (csBase + curIp) >>> 0;
					const off = lin & 0xFFF;
					if (off <= 0xFFC && ((lin & 0xFFFFF000) >>> 0) === this.codePageLinear) {
						this.eip = this.codePageCsIs32 ? ((curIp + 4) >>> 0) : ((curIp + 4) & 0xFFFF);
						return this.ramView.getUint32(this.codePagePhys + off, true);
					}
				}
			}
		}
		const b0 = this.fetch8();
		const b1 = this.fetch8();
		const b2 = this.fetch8();
		const b3 = this.fetch8();
		return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
	}

	private fetchOp(): number {
		return this.op32 ? this.fetch32() : this.fetch16();
	}

	private dataSegIdx(defaultSeg = SREG_DS): number {
		return this.segOverride >= 0 ? this.segOverride : defaultSeg;
	}

	private decodeModRm(): ModRmResult {
		const byte = this.fetchPtr < this.fetchEndPtr ? this.ram[this.fetchPtr++] : this.fetch8();
		const mod = (byte >> 6) & 3;
		const reg = (byte >> 3) & 7;
		const rm = byte & 7;
		const m = this.modrm;
		m.mod = mod;
		m.reg = reg;
		m.rm = rm;
		if (mod === 3) {
			m.segIdx = SREG_DS;
			m.off = 0;
			return m;
		}

		if (this.addr32) {
			// 32-bit ModRM + SIB decoding
			let off = 0;
			let defaultSeg = SREG_DS;
			if (mod === 0 && rm === 5) {
				if (this.fetchPtr + 3 < this.fetchEndPtr) {
					const p = this.fetchPtr;
					this.fetchPtr = p + 4;
					off = (p & 3) === 0 ? this.ram32[p >>> 2] : this.ramView.getUint32(p, true);
				} else {
					off = this.fetch32();
				}
			} else if (rm === 4) {
				const sib = this.fetchPtr < this.fetchEndPtr ? this.ram[this.fetchPtr++] : this.fetch8();
				const scale = (sib >> 6) & 3;
				const index = (sib >> 3) & 7;
				const base = sib & 7;
				if (base === 5 && mod === 0) {
					if (this.fetchPtr + 3 < this.fetchEndPtr) {
						const p = this.fetchPtr;
						this.fetchPtr = p + 4;
						off = (p & 3) === 0 ? this.ram32[p >>> 2] : this.ramView.getUint32(p, true);
					} else {
						off = this.fetch32();
					}
				} else {
					off = this.regs[base] >>> 0;
					if (base === REG_ESP || base === REG_EBP) {
						defaultSeg = SREG_SS;
					}
				}
				if (index !== 4) {
					off = (off + (((this.regs[index] >>> 0) << scale) >>> 0)) >>> 0;
				}
				if (mod === 1) {
					const d8 = this.fetchPtr < this.fetchEndPtr ? this.ram[this.fetchPtr++] : this.fetch8();
					off = (off + ((d8 << 24) >> 24)) >>> 0;
				} else if (mod === 2) {
					let d32: number;
					if (this.fetchPtr + 3 < this.fetchEndPtr) {
						const p = this.fetchPtr;
						this.fetchPtr = p + 4;
						d32 = (p & 3) === 0 ? this.ram32[p >>> 2] : this.ramView.getUint32(p, true);
					} else {
						d32 = this.fetch32();
					}
					off = (off + d32) >>> 0;
				}
			} else {
				off = this.regs[rm] >>> 0;
				if (rm === REG_EBP) {
					defaultSeg = SREG_SS;
				}
				if (mod === 1) {
					const d8 = this.fetchPtr < this.fetchEndPtr ? this.ram[this.fetchPtr++] : this.fetch8();
					off = (off + ((d8 << 24) >> 24)) >>> 0;
				} else if (mod === 2) {
					let d32: number;
					if (this.fetchPtr + 3 < this.fetchEndPtr) {
						const p = this.fetchPtr;
						this.fetchPtr = p + 4;
						d32 = (p & 3) === 0 ? this.ram32[p >>> 2] : this.ramView.getUint32(p, true);
					} else {
						d32 = this.fetch32();
					}
					off = (off + d32) >>> 0;
				}
			}

			m.segIdx = this.segOverride >= 0 ? this.segOverride : defaultSeg;
			m.off = off >>> 0;
			return m;
		}

		let off = 0;
		let defaultSeg = SREG_DS;
		if (mod === 0 && rm === 6) {
			off = this.fetch16();
		} else {
			const regs = this.regs;
			switch (rm) {
				case 0: off = (regs[REG_BX] & 0xFFFF) + (regs[REG_SI] & 0xFFFF); break;
				case 1: off = (regs[REG_BX] & 0xFFFF) + (regs[REG_DI] & 0xFFFF); break;
				case 2: off = (regs[REG_BP] & 0xFFFF) + (regs[REG_SI] & 0xFFFF); defaultSeg = SREG_SS; break;
				case 3: off = (regs[REG_BP] & 0xFFFF) + (regs[REG_DI] & 0xFFFF); defaultSeg = SREG_SS; break;
				case 4: off = regs[REG_SI] & 0xFFFF; break;
				case 5: off = regs[REG_DI] & 0xFFFF; break;
				case 6: off = regs[REG_BP] & 0xFFFF; defaultSeg = SREG_SS; break;
				case 7: off = regs[REG_BX] & 0xFFFF; break;
			}
			if (mod === 1) {
				off += (this.fetch8() << 24) >> 24;
			} else if (mod === 2) {
				off += this.fetch16();
			}
		}

		m.segIdx = this.segOverride >= 0 ? this.segOverride : defaultSeg;
		m.off = off & 0xFFFF;
		return m;
	}

	// a read-modify-write destination is checked for a writable segment before the read, so a
	// CS override store raises #GP(0) even when the page behind it is not present
	private checkRmwSegment(m: ModRmResult): void {
		if (m.mod === 3 || !this.pmode || this.v86) return;
		const seg = this.segCache[m.segIdx];
		if (!seg.present || !isWritableSegment(seg)) throw new CpuException(EXC_GP, 0);
	}

	private readRm8(m: ModRmResult): number {
		if (m.mod === 3) return this.getReg8(m.rm);
		return this.readMem8(m.segIdx, m.off);
	}

	private writeRm8(m: ModRmResult, val: number): void {
		if (m.mod === 3) {
			this.setReg8(m.rm, val);
		} else {
			this.writeMem8(m.segIdx, m.off, val & 0xFF);
		}
	}

	private readRm16(m: ModRmResult): number {
		if (m.mod === 3) return this.getReg16(m.rm);
		return this.readMem16(m.segIdx, m.off);
	}

	private writeRm16(m: ModRmResult, val: number): void {
		if (m.mod === 3) {
			this.setReg16(m.rm, val);
		} else {
			this.writeMem16(m.segIdx, m.off, val & 0xFFFF);
		}
	}

	private readRm32(m: ModRmResult): number {
		if (m.mod === 3) return this.regs[m.rm] >>> 0;
		return this.readMem32(m.segIdx, m.off);
	}

	private writeRm32(m: ModRmResult, val: number): void {
		if (m.mod === 3) {
			this.regs[m.rm] = val >>> 0;
		} else {
			this.writeMem32(m.segIdx, m.off, val >>> 0);
		}
	}

	private readRmOp(m: ModRmResult): number {
		return this.op32 ? this.readRm32(m) : this.readRm16(m);
	}

	private writeRmOp(m: ModRmResult, val: number): void {
		if (this.op32) this.writeRm32(m, val);
		else this.writeRm16(m, val);
	}

	// Flag computation helpers
	private setSzp8(v: number): void {
		const b = v & 0xFF;
		this.eflags = ((this.eflags & ~(FLAG_SF | FLAG_ZF | FLAG_PF))
			| (b === 0 ? FLAG_ZF : 0)
			| ((b & 0x80) ? FLAG_SF : 0)
			| PARITY_TABLE[b]) >>> 0;
	}

	private setSzp16(v: number): void {
		const w = v & 0xFFFF;
		this.eflags = ((this.eflags & ~(FLAG_SF | FLAG_ZF | FLAG_PF))
			| (w === 0 ? FLAG_ZF : 0)
			| ((w & 0x8000) ? FLAG_SF : 0)
			| PARITY_TABLE[w & 0xFF]) >>> 0;
	}

	private setSzp32(v: number): void {
		const d = v >>> 0;
		this.eflags = ((this.eflags & ~(FLAG_SF | FLAG_ZF | FLAG_PF))
			| (d === 0 ? FLAG_ZF : 0)
			| ((d & 0x80000000) !== 0 ? FLAG_SF : 0)
			| PARITY_TABLE[d & 0xFF]) >>> 0;
	}

	private add8(a: number, b: number, carry = 0): number {
		const res = a + b + carry;
		const r8 = res & 0xFF;
		this.eflags = ((this.eflags & ~(FLAG_SF | FLAG_ZF | FLAG_PF | FLAG_CF | FLAG_AF | FLAG_OF))
			| (r8 === 0 ? FLAG_ZF : 0)
			| ((r8 & 0x80) ? FLAG_SF : 0)
			| PARITY_TABLE[r8]
			| (res > 0xFF ? FLAG_CF : 0)
			| (((a ^ b ^ r8) & 0x10) ? FLAG_AF : 0)
			| (((a ^ r8) & (b ^ r8) & 0x80) ? FLAG_OF : 0)) >>> 0;
		return r8;
	}

	private add16(a: number, b: number, carry = 0): number {
		const res = a + b + carry;
		const r16 = res & 0xFFFF;
		this.eflags = ((this.eflags & ~(FLAG_SF | FLAG_ZF | FLAG_PF | FLAG_CF | FLAG_AF | FLAG_OF))
			| (r16 === 0 ? FLAG_ZF : 0)
			| ((r16 & 0x8000) ? FLAG_SF : 0)
			| PARITY_TABLE[r16 & 0xFF]
			| (res > 0xFFFF ? FLAG_CF : 0)
			| (((a ^ b ^ r16) & 0x10) ? FLAG_AF : 0)
			| (((a ^ r16) & (b ^ r16) & 0x8000) ? FLAG_OF : 0)) >>> 0;
		return r16;
	}

	private add32(a: number, b: number, carry = 0): number {
		const ua = a >>> 0;
		const ub = b >>> 0;
		const res = ua + ub + carry;
		const r32 = res >>> 0;
		this.eflags = ((this.eflags & ~(FLAG_SF | FLAG_ZF | FLAG_PF | FLAG_CF | FLAG_AF | FLAG_OF))
			| (r32 === 0 ? FLAG_ZF : 0)
			| ((r32 & 0x80000000) !== 0 ? FLAG_SF : 0)
			| PARITY_TABLE[r32 & 0xFF]
			| (res > 0xFFFFFFFF ? FLAG_CF : 0)
			| (((ua ^ ub ^ r32) & 0x10) !== 0 ? FLAG_AF : 0)
			| ((((ua ^ r32) & (ub ^ r32)) & 0x80000000) !== 0 ? FLAG_OF : 0)) >>> 0;
		return r32;
	}

	private sub8(a: number, b: number, borrow = 0): number {
		const res = a - b - borrow;
		const r8 = res & 0xFF;
		this.eflags = ((this.eflags & ~(FLAG_SF | FLAG_ZF | FLAG_PF | FLAG_CF | FLAG_AF | FLAG_OF))
			| (r8 === 0 ? FLAG_ZF : 0)
			| ((r8 & 0x80) ? FLAG_SF : 0)
			| PARITY_TABLE[r8]
			| (res < 0 ? FLAG_CF : 0)
			| (((a ^ b ^ r8) & 0x10) ? FLAG_AF : 0)
			| (((a ^ b) & (a ^ r8) & 0x80) ? FLAG_OF : 0)) >>> 0;
		return r8;
	}

	private sub16(a: number, b: number, borrow = 0): number {
		const res = a - b - borrow;
		const r16 = res & 0xFFFF;
		this.eflags = ((this.eflags & ~(FLAG_SF | FLAG_ZF | FLAG_PF | FLAG_CF | FLAG_AF | FLAG_OF))
			| (r16 === 0 ? FLAG_ZF : 0)
			| ((r16 & 0x8000) ? FLAG_SF : 0)
			| PARITY_TABLE[r16 & 0xFF]
			| (res < 0 ? FLAG_CF : 0)
			| (((a ^ b ^ r16) & 0x10) ? FLAG_AF : 0)
			| (((a ^ b) & (a ^ r16) & 0x8000) ? FLAG_OF : 0)) >>> 0;
		return r16;
	}

	private sub32(a: number, b: number, borrow = 0): number {
		const ua = a >>> 0;
		const ub = b >>> 0;
		const res = ua - ub - borrow;
		const r32 = res >>> 0;
		this.eflags = ((this.eflags & ~(FLAG_SF | FLAG_ZF | FLAG_PF | FLAG_CF | FLAG_AF | FLAG_OF))
			| (r32 === 0 ? FLAG_ZF : 0)
			| ((r32 & 0x80000000) !== 0 ? FLAG_SF : 0)
			| PARITY_TABLE[r32 & 0xFF]
			| (res < 0 ? FLAG_CF : 0)
			| (((ua ^ ub ^ r32) & 0x10) !== 0 ? FLAG_AF : 0)
			| ((((ua ^ ub) & (ua ^ r32)) & 0x80000000) !== 0 ? FLAG_OF : 0)) >>> 0;
		return r32;
	}

	private logic8(r: number): number {
		const r8 = r & 0xFF;
		this.eflags = ((this.eflags & ~(FLAG_SF | FLAG_ZF | FLAG_PF | FLAG_CF | FLAG_OF | FLAG_AF))
			| (r8 === 0 ? FLAG_ZF : 0)
			| ((r8 & 0x80) ? FLAG_SF : 0)
			| PARITY_TABLE[r8]) >>> 0;
		return r8;
	}

	private logic16(r: number): number {
		const r16 = r & 0xFFFF;
		this.eflags = ((this.eflags & ~(FLAG_SF | FLAG_ZF | FLAG_PF | FLAG_CF | FLAG_OF | FLAG_AF))
			| (r16 === 0 ? FLAG_ZF : 0)
			| ((r16 & 0x8000) ? FLAG_SF : 0)
			| PARITY_TABLE[r16 & 0xFF]) >>> 0;
		return r16;
	}

	private logic32(r: number): number {
		const r32 = r >>> 0;
		this.eflags = ((this.eflags & ~(FLAG_SF | FLAG_ZF | FLAG_PF | FLAG_CF | FLAG_OF | FLAG_AF))
			| (r32 === 0 ? FLAG_ZF : 0)
			| ((r32 & 0x80000000) !== 0 ? FLAG_SF : 0)
			| PARITY_TABLE[r32 & 0xFF]) >>> 0;
		return r32;
	}

	private alu8(op: number, a: number, b: number): number {
		switch (op & 7) {
			case 0: return this.add8(a, b, 0);
			case 1: return this.logic8(a | b);
			case 2: return this.add8(a, b, this.getFlag(FLAG_CF) ? 1 : 0);
			case 3: return this.sub8(a, b, this.getFlag(FLAG_CF) ? 1 : 0);
			case 4: return this.logic8(a & b);
			case 5: return this.sub8(a, b, 0);
			case 6: return this.logic8(a ^ b);
			case 7: this.sub8(a, b, 0); return a; // CMP
			default: return a;
		}
	}

	private alu16(op: number, a: number, b: number): number {
		switch (op & 7) {
			case 0: return this.add16(a, b, 0);
			case 1: return this.logic16(a | b);
			case 2: return this.add16(a, b, this.getFlag(FLAG_CF) ? 1 : 0);
			case 3: return this.sub16(a, b, this.getFlag(FLAG_CF) ? 1 : 0);
			case 4: return this.logic16(a & b);
			case 5: return this.sub16(a, b, 0);
			case 6: return this.logic16(a ^ b);
			case 7: this.sub16(a, b, 0); return a; // CMP
			default: return a;
		}
	}

	private alu32(op: number, a: number, b: number): number {
		switch (op & 7) {
			case 0: return this.add32(a, b, 0);
			case 1: return this.logic32(a | b);
			case 2: return this.add32(a, b, this.getFlag(FLAG_CF) ? 1 : 0);
			case 3: return this.sub32(a, b, this.getFlag(FLAG_CF) ? 1 : 0);
			case 4: return this.logic32(a & b);
			case 5: return this.sub32(a, b, 0);
			case 6: return this.logic32(a ^ b);
			case 7: this.sub32(a, b, 0); return a >>> 0; // CMP
			default: return a >>> 0;
		}
	}

	private aluOp(op: number, a: number, b: number): number {
		return this.op32 ? this.alu32(op, a, b) : this.alu16(op, a, b);
	}

	private inc8(a: number): number {
		const r = (a + 1) & 0xFF;
		this.setSzp8(r);
		this.setFlag(FLAG_AF, (r & 0x0F) === 0);
		this.setFlag(FLAG_OF, a === 0x7F);
		return r;
	}

	private inc16(a: number): number {
		const r = (a + 1) & 0xFFFF;
		this.setSzp16(r);
		this.setFlag(FLAG_AF, (r & 0x0F) === 0);
		this.setFlag(FLAG_OF, a === 0x7FFF);
		return r;
	}

	private inc32(a: number): number {
		const ua = a >>> 0;
		const r = (ua + 1) >>> 0;
		this.setSzp32(r);
		this.setFlag(FLAG_AF, (r & 0x0F) === 0);
		this.setFlag(FLAG_OF, ua === 0x7FFFFFFF);
		return r;
	}

	private dec8(a: number): number {
		const r = (a - 1) & 0xFF;
		this.setSzp8(r);
		this.setFlag(FLAG_AF, (a & 0x0F) === 0);
		this.setFlag(FLAG_OF, a === 0x80);
		return r;
	}

	private dec16(a: number): number {
		const r = (a - 1) & 0xFFFF;
		this.setSzp16(r);
		this.setFlag(FLAG_AF, (a & 0x0F) === 0);
		this.setFlag(FLAG_OF, a === 0x8000);
		return r;
	}

	private dec32(a: number): number {
		const ua = a >>> 0;
		const r = (ua - 1) >>> 0;
		this.setSzp32(r);
		this.setFlag(FLAG_AF, (ua & 0x0F) === 0);
		this.setFlag(FLAG_OF, ua === 0x80000000);
		return r;
	}

	private shift8(op: number, val: number, rawCount: number): number {
		const count = rawCount & 0x1F;
		if (count === 0) return val & 0xFF;
		let v = val & 0xFF;
		let cf = this.getFlag(FLAG_CF) ? 1 : 0;
		switch (op & 7) {
			case 0: { // ROL
				const c = count & 7;
				if (c > 0) v = ((v << c) | (v >>> (8 - c))) & 0xFF;
				cf = v & 1;
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, ((v >> 7) ^ cf) !== 0);
				return v;
			}
			case 1: { // ROR
				const c = count & 7;
				if (c > 0) v = ((v >>> c) | (v << (8 - c))) & 0xFF;
				cf = (v >> 7) & 1;
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, (((v >> 7) ^ (v >> 6)) & 1) !== 0);
				return v;
			}
			case 2: { // RCL
				const c = count % 9;
				for (let i = 0; i < c; i++) {
					const msb = (v >> 7) & 1;
					v = ((v << 1) | cf) & 0xFF;
					cf = msb;
				}
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, ((v >> 7) ^ cf) !== 0);
				return v;
			}
			case 3: { // RCR
				const c = count % 9;
				for (let i = 0; i < c; i++) {
					const lsb = v & 1;
					v = ((v >>> 1) | (cf << 7)) & 0xFF;
					cf = lsb;
				}
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, (((v >> 7) ^ (v >> 6)) & 1) !== 0);
				return v;
			}
			case 4:
			case 6: { // SHL / SAL
				if (count > 8) {
					cf = 0;
					v = 0;
				} else {
					cf = (v >> (8 - count)) & 1;
					v = (v << count) & 0xFF;
				}
				this.setSzp8(v);
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, ((v >> 7) ^ cf) !== 0);
				return v;
			}
			case 5: { // SHR
				const origMsb = (v >> 7) & 1;
				if (count > 8) {
					cf = 0;
					v = 0;
				} else {
					cf = (v >>> (count - 1)) & 1;
					v = (v >>> count) & 0xFF;
				}
				this.setSzp8(v);
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, origMsb !== 0);
				return v;
			}
			case 7: { // SAR
				const sv = sign8(v);
				if (count >= 8) {
					cf = sv < 0 ? 1 : 0;
					v = sv < 0 ? 0xFF : 0x00;
				} else {
					cf = (sv >> (count - 1)) & 1;
					v = (sv >> count) & 0xFF;
				}
				this.setSzp8(v);
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, false);
				return v;
			}
			default: return v;
		}
	}

	private shift16(op: number, val: number, rawCount: number): number {
		const count = rawCount & 0x1F;
		if (count === 0) return val & 0xFFFF;
		let v = val & 0xFFFF;
		let cf = this.getFlag(FLAG_CF) ? 1 : 0;
		switch (op & 7) {
			case 0: { // ROL
				const c = count & 15;
				if (c > 0) v = ((v << c) | (v >>> (16 - c))) & 0xFFFF;
				cf = v & 1;
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, ((v >> 15) ^ cf) !== 0);
				return v;
			}
			case 1: { // ROR
				const c = count & 15;
				if (c > 0) v = ((v >>> c) | (v << (16 - c))) & 0xFFFF;
				cf = (v >> 15) & 1;
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, (((v >> 15) ^ (v >> 14)) & 1) !== 0);
				return v;
			}
			case 2: { // RCL
				const c = count % 17;
				for (let i = 0; i < c; i++) {
					const msb = (v >> 15) & 1;
					v = ((v << 1) | cf) & 0xFFFF;
					cf = msb;
				}
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, ((v >> 15) ^ cf) !== 0);
				return v;
			}
			case 3: { // RCR
				const c = count % 17;
				for (let i = 0; i < c; i++) {
					const lsb = v & 1;
					v = ((v >>> 1) | (cf << 15)) & 0xFFFF;
					cf = lsb;
				}
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, (((v >> 15) ^ (v >> 14)) & 1) !== 0);
				return v;
			}
			case 4:
			case 6: { // SHL / SAL
				if (count > 16) {
					cf = 0;
					v = 0;
				} else {
					cf = (v >> (16 - count)) & 1;
					v = (v << count) & 0xFFFF;
				}
				this.setSzp16(v);
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, ((v >> 15) ^ cf) !== 0);
				return v;
			}
			case 5: { // SHR
				const origMsb = (v >> 15) & 1;
				if (count > 16) {
					cf = 0;
					v = 0;
				} else {
					cf = (v >>> (count - 1)) & 1;
					v = (v >>> count) & 0xFFFF;
				}
				this.setSzp16(v);
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, origMsb !== 0);
				return v;
			}
			case 7: { // SAR
				const sv = sign16(v);
				if (count >= 16) {
					cf = sv < 0 ? 1 : 0;
					v = sv < 0 ? 0xFFFF : 0x0000;
				} else {
					cf = (sv >> (count - 1)) & 1;
					v = (sv >> count) & 0xFFFF;
				}
				this.setSzp16(v);
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, false);
				return v;
			}
			default: return v;
		}
	}

	private shift32(op: number, val: number, rawCount: number): number {
		const count = rawCount & 0x1F;
		if (count === 0) return val >>> 0;
		let v = val >>> 0;
		let cf = this.getFlag(FLAG_CF) ? 1 : 0;
		switch (op & 7) {
			case 0: { // ROL
				v = ((v << count) | (v >>> (32 - count))) >>> 0;
				cf = v & 1;
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, (((v >>> 31) ^ cf) & 1) !== 0);
				return v;
			}
			case 1: { // ROR
				v = ((v >>> count) | (v << (32 - count))) >>> 0;
				cf = (v >>> 31) & 1;
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, (((v >>> 31) ^ (v >>> 30)) & 1) !== 0);
				return v;
			}
			case 2: { // RCL
				for (let i = 0; i < count; i++) {
					const msb = (v >>> 31) & 1;
					v = ((v << 1) | cf) >>> 0;
					cf = msb;
				}
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, (((v >>> 31) ^ cf) & 1) !== 0);
				return v;
			}
			case 3: { // RCR
				for (let i = 0; i < count; i++) {
					const lsb = v & 1;
					v = ((v >>> 1) | (cf << 31)) >>> 0;
					cf = lsb;
				}
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, (((v >>> 31) ^ (v >>> 30)) & 1) !== 0);
				return v;
			}
			case 4:
			case 6: { // SHL / SAL
				cf = (v >>> (32 - count)) & 1;
				v = (v << count) >>> 0;
				this.setSzp32(v);
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, (((v >>> 31) ^ cf) & 1) !== 0);
				return v;
			}
			case 5: { // SHR
				const origMsb = (v >>> 31) & 1;
				cf = (v >>> (count - 1)) & 1;
				v = (v >>> count) >>> 0;
				this.setSzp32(v);
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, origMsb !== 0);
				return v;
			}
			case 7: { // SAR
				const sv = sign32(v);
				cf = (sv >> (count - 1)) & 1;
				v = (sv >> count) >>> 0;
				this.setSzp32(v);
				this.setFlag(FLAG_CF, cf !== 0);
				if (count === 1) this.setFlag(FLAG_OF, false);
				return v;
			}
			default: return v;
		}
	}

	private testCond(cc: number): boolean {
		const cf = this.getFlag(FLAG_CF);
		const zf = this.getFlag(FLAG_ZF);
		const sf = this.getFlag(FLAG_SF);
		const of = this.getFlag(FLAG_OF);
		const pf = this.getFlag(FLAG_PF);
		switch (cc & 0x0F) {
			case 0x0: return of;
			case 0x1: return !of;
			case 0x2: return cf;
			case 0x3: return !cf;
			case 0x4: return zf;
			case 0x5: return !zf;
			case 0x6: return cf || zf;
			case 0x7: return !cf && !zf;
			case 0x8: return sf;
			case 0x9: return !sf;
			case 0xA: return pf;
			case 0xB: return !pf;
			case 0xC: return sf !== of;
			case 0xD: return sf === of;
			case 0xE: return zf || (sf !== of);
			case 0xF: return !zf && (sf === of);
			default: return false;
		}
	}

	softwareInterrupt(vec: number, isSoftwareInt = false): void {
		this.syncEipFromFetch();
		this.halted = false;
		if (!this.pmode) {
			if (isSoftwareInt && vec === 0x28 && (this.eflags & FLAG_IF) !== 0) {
				// DOS / Win2.03 / Win3.0 idle loops spin on INT 28h; when unhooked (IVT[0x28] -> IRET
				// 0xCF) and IF=1, halt until the next IRQ instead of burning 100% CPU.
				const ivt = this.memory.getInterruptVector(0x28);
				if (this.memory.readSeg8(ivt.seg, ivt.off) === 0xCF) {
					this.halted = true;
					return;
				}
			}
			this.push16(this.flags);
			this.push16(this.sregs[SREG_CS]);
			this.push16(this.ip);
			this.eflags = (this.eflags & ~(FLAG_IF | FLAG_TF)) >>> 0;
			const ivt = this.memory.getInterruptVector(vec);
			this.cs = ivt.seg;
			this.ip = ivt.off;
			return;
		}
		if (this.isCompatibilityMode()) {
			this.dispatchCompatInterrupt(vec, undefined, isSoftwareInt, false);
			return;
		}
		dispatchProtectedInterrupt(this, vec, isSoftwareInt, null);
	}

	raiseException(err: CpuException, faultEip: number): void {
		if (err.cr2 !== null) {
			this.mmu.cr2 = err.cr2 >>> 0;
		}
		this.fetchPtr = -1;
		this.fetchEndPtr = -1;
		this.eip = faultEip >>> 0;
		// Windows 98 without APM loops VMPoll.VXD (INT 2Fh AX=1607h BX=0018h CX=0000h)
		// via a V86 #UD callback when idle. Halt once until the next IRQ wakes the guest,
		// then let the resumed #UD return cleanly to VMM32.
		if (
			err.vector === 6 &&
			(this.eflags & FLAG_VM) !== 0 &&
			(this.eflags & FLAG_IF) !== 0 &&
			(this.regs[REG_EAX] & 0xFFFF) === 0x1607 &&
			(this.regs[REG_EBX] & 0xFFFF) === 0x0018 &&
			(this.regs[REG_ECX] & 0xFFFF) === 0 &&
			!this.memory.hasPendingIrq() &&
			!(this.localApic !== null && this.localApic.hasPendingInterrupt())
		) {
			if (!this.idleHaltResume) {
				this.idleHaltResume = true;
				this.halted = true;
				return;
			}
			this.idleHaltResume = false;
		}
		if (!this.pmode) {
			this.softwareInterrupt(err.vector, false);
			return;
		}
		if (this.isCompatibilityMode()) {
			this.dispatchCompatInterrupt(err.vector, err.errorCode ?? undefined, false, true);
			return;
		}
		if (this.inDoubleFault) {
			// Triple fault: halt CPU cleanly.
			this.halted = true;
			return;
		}
		if (this.inException) {
			this.inDoubleFault = true;
			try {
				dispatchProtectedInterrupt(this, EXC_DF, false, 0);
			} catch {
				this.halted = true;
			} finally {
				this.inDoubleFault = false;
			}
			return;
		}
		this.inException = true;
		try {
			dispatchProtectedInterrupt(this, err.vector, false, err.errorCode);
		} catch (nested) {
			if (nested instanceof CpuException) {
				this.inDoubleFault = true;
				try {
					dispatchProtectedInterrupt(this, EXC_DF, false, 0);
				} catch {
					this.halted = true;
				} finally {
					this.inDoubleFault = false;
				}
			} else {
				throw nested;
			}
		} finally {
			this.inException = false;
		}
	}

	deliverPendingIrq(): boolean {
		const ifSet = this.longMode64Active
			? (this.x64.rflags & BigInt(FLAG_IF)) !== 0n
			: this.getFlag(FLAG_IF);
		if (!ifSet || this.irqInhibit) return false;
		if (this.localApic !== null) {
			const apicVec = this.localApic.takePendingVector();
			if (apicVec >= 16) {
				this.halted = false;
				if (this.longMode64Active) {
					this.x64.halted = false;
					this.x64.deliverInterrupt(apicVec, undefined, false);
					this.mirrorX64State();
				} else {
					this.softwareInterrupt(apicVec, false);
				}
				return true;
			}
		}
		const master = this.memory.picMaster;
		const slave = this.memory.picSlave;
		// Keep cascade IRQ 2 asserted on master whenever slave has an unmasked pending IRQ.
		if ((slave.irr & ~slave.imr & 0xFF) !== 0) {
			master.irr |= 1 << 2;
		}
		let vec = master.getPendingVector();
		if (vec < 0) return false;
		if (vec === ((master.vectorBase + 2) & 0xFF)) {
			const slaveVec = slave.getPendingVector();
			if (slaveVec >= 0) {
				vec = slaveVec;
			} else {
				// Spurious IRQ from slave (IRQ 15) if masked before acknowledge.
				master.isr &= ~(1 << 2);
				return false;
			}
		}
		if (this.longMode64Active) {
			this.halted = false;
			this.x64.halted = false;
			this.x64.deliverInterrupt(vec, undefined, false);
			this.mirrorX64State();
		} else {
			this.softwareInterrupt(vec, false);
		}
		return true;
	}

	// Execute a single instruction (returns false if halted or terminated).
	step(): boolean {
		if (this.terminated) return false;

		if (this.longMode64Active) {
			if (this.irqInhibit) {
				this.irqInhibit = false;
			} else if (
				(this.x64.rflags & BigInt(FLAG_IF)) !== 0n &&
				(this.memory.hasPendingIrq() || (this.localApic !== null && this.localApic.hasPendingInterrupt()))
			) {
				try {
					this.deliverPendingIrq();
				} catch (err) {
					if (err instanceof X64Fault) {
						this.lastX64Fault = err;
						this.halted = true;
						this.x64.halted = true;
						return false;
					}
					throw err;
				}
			}
			if (this.halted || this.x64.halted) {
				this.halted = true;
				return false;
			}
			this.x64.tsc = BigInt(this.cycles);
			const prevCs = this.x64.cs;
			try {
				this.x64.step();
			} catch (err) {
				if (err instanceof X64Fault) {
					this.lastX64Fault = err;
					this.halted = true;
					this.x64.halted = true;
					this.mirrorX64State();
					return false;
				}
				throw err;
			}
			this.cycles++;
			this.mirrorX64State();
			this.syncX64CsAndCheckExit(prevCs);
			return !this.terminated;
		}

		if (this.irqInhibit) {
			this.irqInhibit = false;
		} else if (
			(this.eflags & FLAG_IF) !== 0 &&
			(this.memory.hasPendingIrq() || (this.localApic !== null && this.localApic.hasPendingInterrupt()))
		) {
			try {
				this.deliverPendingIrq();
			} catch (err) {
				if (err instanceof CpuException) {
					this.raiseException(err, this.eip);
				} else {
					throw err;
				}
			}
		}

		if (this.halted) {
			return false;
		}

		const startEip = this.eip;
		const startEsp = this.regs[REG_ESP];
		const startEflags = this.eflags;
		const default32 = (this.mmu.cr0 & CR0_PE) !== 0 && (this.eflags & FLAG_VM) === 0 && this.segCache[SREG_CS].is32;
		this.segOverride = -1;
		this.repPrefix = 0;
		this.has66Prefix = false;
		this.op32 = default32;
		this.addr32 = default32;

		try {
			let op = this.fetch8();
			if (
				op === 0x26 || op === 0x2E || op === 0x36 || op === 0x3E ||
				op === 0x64 || op === 0x65 || op === 0x66 || op === 0x67 ||
				op === 0xF0 || op === 0xF2 || op === 0xF3
			) {
				for (let p = 0; p < 14; p++) {
					if (op === 0x26) { this.segOverride = SREG_ES; op = this.fetch8(); }
					else if (op === 0x2E) { this.segOverride = SREG_CS; op = this.fetch8(); }
					else if (op === 0x36) { this.segOverride = SREG_SS; op = this.fetch8(); }
					else if (op === 0x3E) { this.segOverride = SREG_DS; op = this.fetch8(); }
					else if (op === 0x64) { this.segOverride = SREG_FS; op = this.fetch8(); }
					else if (op === 0x65) { this.segOverride = SREG_GS; op = this.fetch8(); }
					else if (op === 0x66) { this.has66Prefix = true; this.op32 = !default32; op = this.fetch8(); }
					else if (op === 0x67) { this.addr32 = !default32; op = this.fetch8(); }
					else if (op === 0xF0) { op = this.fetch8(); } // LOCK
					else if (op === 0xF2 || op === 0xF3) { this.repPrefix = op; op = this.fetch8(); }
					else break;
				}
			}

			this.cycles++;
			this.execOpcode(op);
		} catch (err) {
			if (err instanceof CpuException) {
				// a fault leaves the flags as they were: ALU ops compute them before the write
				// that faults (a CS override store, an unmapped page)
				this.regs[REG_ESP] = startEsp;
				this.eflags = startEflags;
				this.raiseException(err, startEip);
			} else {
				throw err;
			}
		}

		return !this.terminated;
	}

	run(maxInstructions: number): number {
		let count = 0;
		this.pauseSpinCount = 0;
		this.pauseYield = false;
		const jit = this.jit;
		const mem = this.memory;
		let checkJit = true;
		let jitRetryCountdown = 0;
		while (count < maxInstructions && !this.terminated) {
			if (this.longMode64Active) {
				if (this.halted || this.x64.halted) {
					if (
						(this.x64.rflags & 0x200n) !== 0n &&
						(mem.hasPendingIrq() || (this.localApic !== null && this.localApic.hasPendingInterrupt()))
					) {
						if (!this.step()) break;
						count++;
						continue;
					}
					this.halted = true;
					break;
				}
				const x = this.x64;
				let ran = 0;
				while (count < maxInstructions && !this.terminated && this.longMode64Active && !x.halted) {
					if (
						(x.rflags & 0x200n) !== 0n &&
						(mem.hasPendingIrq() || (this.localApic !== null && this.localApic.hasPendingInterrupt()))
					) {
						this.mirrorX64State();
						if (!this.step()) {
							ran = 0;
							break;
						}
						count++;
						ran = 0;
						continue;
					}
					x.tsc = BigInt(this.cycles);
					if (x.jit.enabled) {
						try {
							const burst = x.jit.tryExecuteBurst(Math.min(maxInstructions - count, 32768));
							if (burst > 0) {
								this.cycles += burst;
								count += burst;
								ran += burst;
								continue;
							}
						} catch (err) {
							if (err instanceof X64Fault) {
								this.lastX64Fault = err;
								this.halted = true;
								x.halted = true;
								this.mirrorX64State();
								return count;
							}
							throw err;
						}
					}
					const prevCs = x.cs;
					try {
						x.step();
					} catch (err) {
						if (err instanceof X64Fault) {
							this.lastX64Fault = err;
							this.halted = true;
							x.halted = true;
							this.mirrorX64State();
							return count;
						}
						throw err;
					}
					this.cycles++;
					count++;
					ran++;
					if (x.cs !== prevCs || (x.msr.efer & EFER_LMA) === 0n) {
						this.mirrorX64State();
						this.syncX64CsAndCheckExit(prevCs);
						ran = 0;
						if (!this.longMode64Active) break;
					}
				}
				if (ran > 0) {
					this.mirrorX64State();
				}
				if (x.halted) {
					this.halted = true;
					break;
				}
				continue;
			}
			if (
				checkJit &&
				!this.longMode64Active &&
				!this.halted &&
				jit.enabled &&
				!this.irqInhibit &&
				((this.eflags & FLAG_IF) === 0 || (!mem.hasPendingIrq() && (this.localApic === null || !this.localApic.hasPendingInterrupt())))
			) {
				const ran = jit.tryExecuteBurst(maxInstructions - count);
				if (ran > 0) {
					count += ran;
					checkJit = true;
					jitRetryCountdown = 4;
					continue;
				}
			}
			if (
				!this.longMode64Active &&
				!this.halted &&
				!this.irqInhibit &&
				(this.mmu.cr0 & CR0_PE) !== 0 &&
				(this.eflags & (FLAG_VM | FLAG_TF)) === 0 &&
				this.segCache[SREG_CS].present &&
				this.segCache[SREG_CS].is32 &&
				this.segCache[SREG_CS].base === 0 &&
				((this.eflags & FLAG_IF) === 0 || (!mem.hasPendingIrq() && (this.localApic === null || !this.localApic.hasPendingInterrupt())))
			) {
				const coldRan = this.stepColdBurst32(jit.getColdBurstLimit(maxInstructions - count), jit);
				count += coldRan;
				if (this.pauseYield) {
					this.pauseYield = false;
					break;
				}
				if (this.halted || this.terminated) break;
				checkJit = true;
				continue;
			}
			const prevEip = this.eip;
			if (!this.step()) break;
			count++;
			if (this.pauseYield) {
				this.pauseYield = false;
				break;
			}
			const nextEip = this.eip;
			if (jitRetryCountdown > 0) {
				jitRetryCountdown--;
				checkJit = true;
			} else {
				checkJit = nextEip <= prevEip || (nextEip - prevEip) > 15 || (count & 7) === 0;
			}
		}
		return count;
	}

	private stepColdBurst32(maxSteps: number, jit: DosWasmJit): number {
		const startCpl = this.cpl;
		const isUser = startCpl === 3;
		const startIf = this.eflags & FLAG_IF;
		const singleStepOnly = jit.getColdBurstLimit(2) <= 1;
		const ram = this.ram;
		let steps = 0;
		let stepStartEip = this.eip >>> 0;
		let stepStartEsp = this.regs[REG_ESP];
		let stepStartEflags = this.eflags;

		try {
			while (steps < maxSteps) {
				this.segOverride = -1;
				this.repPrefix = 0;
				this.has66Prefix = false;
				this.op32 = true;
				this.addr32 = true;

				if (this.fetchPtr < 0 || this.fetchPtr >= this.fetchEndPtr) {
					const curEip = this.fetchPtr >= 0
						? (this.fetchBaseEip + (this.fetchPtr - this.fetchStartPtr)) >>> 0
						: (this.eip >>> 0);
					stepStartEip = curEip;
					this.eip = curEip;
					const linPage = (curEip & 0xFFFFF000) >>> 0;
					let physPage: number;
					if (
						this.codePageLinear === linPage &&
						this.mmu.tlbEpoch === this.codePageTlbEpoch &&
						this.codePagePmode &&
						!this.codePageV86 &&
						this.codePageCsIs32 &&
						this.codePageCsBase === 0 &&
						this.codePageIsUser === isUser
					) {
						physPage = this.codePagePhys;
					} else {
						try {
							physPage = this.mmu.translateCodePage(linPage, isUser);
						} catch (err) {
							if (err instanceof CpuException) {
								this.fetchPtr = -1;
								this.fetchEndPtr = -1;
								const pf = err.vector === EXC_PF
									? new CpuException(EXC_PF, err.errorCode, curEip)
									: err;
								this.raiseException(pf, curEip);
								steps++;
								break;
							}
							throw err;
						}
						if (physPage >= 0) {
							this.codePageLinear = linPage;
							this.codePagePhys = physPage;
							this.codePageTlbEpoch = this.mmu.tlbEpoch;
							this.codePageCsSel = this.sregs[SREG_CS];
							this.codePageCsBase = 0;
							this.codePagePmode = true;
							this.codePageV86 = false;
							this.codePageIsUser = isUser;
							this.codePageCsIs32 = true;
						}
					}
					if (physPage >= 0) {
						this.fetchBaseEip = linPage;
						this.fetchStartPtr = physPage;
						this.fetchEndPtr = physPage + 0x1000;
						this.fetchPtr = physPage + (curEip & 0xFFF);
					} else {
						this.fetchPtr = -1;
						this.fetchEndPtr = -1;
					}
				}

				stepStartEip = this.fetchPtr >= 0
					? (this.fetchBaseEip + (this.fetchPtr - this.fetchStartPtr)) >>> 0
					: (this.eip >>> 0);
				stepStartEsp = this.regs[REG_ESP];
				stepStartEflags = this.eflags;

				let op = this.fetchPtr < this.fetchEndPtr ? ram[this.fetchPtr++] : this.fetch8();
				if (COLD_PREFIX_OP[op] !== 0) {
					for (let p = 0; p < 14; p++) {
						if (op === 0x26) { this.segOverride = SREG_ES; }
						else if (op === 0x2E) { this.segOverride = SREG_CS; }
						else if (op === 0x36) { this.segOverride = SREG_SS; }
						else if (op === 0x3E) { this.segOverride = SREG_DS; }
						else if (op === 0x64) { this.segOverride = SREG_FS; }
						else if (op === 0x65) { this.segOverride = SREG_GS; }
						else if (op === 0x66) { this.has66Prefix = true; this.op32 = false; }
						else if (op === 0x67) { this.addr32 = false; }
						else if (op === 0xF2 || op === 0xF3) { this.repPrefix = op; }
						else if (op !== 0xF0) { break; }
						op = this.fetchPtr < this.fetchEndPtr ? ram[this.fetchPtr++] : this.fetch8();
					}
				}

				this.cycles++;
				this.execOpcode(op);
				steps++;

				if (COLD_SYS_OP[op] !== 0) {
					if (
						this.halted ||
						this.irqInhibit ||
						this.terminated ||
						this.pauseYield ||
						this.longMode64Active ||
						(this.eflags & (FLAG_VM | FLAG_TF)) !== 0 ||
						this.cpl !== startCpl ||
						(this.mmu.cr0 & CR0_PE) === 0 ||
						!this.segCache[SREG_CS].is32 ||
						this.segCache[SREG_CS].base !== 0 ||
						((this.eflags & FLAG_IF) !== 0 && startIf === 0) ||
						op === 0xFE
					) {
						this.syncEipFromFetch();
						break;
					}
					if (this.fetchPtr >= 0 && this.mmu.tlbEpoch !== this.codePageTlbEpoch) {
						this.syncEipFromFetch();
					}
				}

				const nextEip = this.fetchPtr >= 0
					? (this.fetchBaseEip + (this.fetchPtr - this.fetchStartPtr)) >>> 0
					: (this.eip >>> 0);
				if (nextEip <= stepStartEip || jit.hasCompiled32(nextEip, isUser)) {
					this.syncEipFromFetch();
					break;
				}
				if (singleStepOnly && ((nextEip - stepStartEip) >>> 0) > 15) {
					this.syncEipFromFetch();
					break;
				}
			}
		} catch (err) {
			if (err instanceof CpuException) {
				this.fetchPtr = -1;
				this.fetchEndPtr = -1;
				this.regs[REG_ESP] = stepStartEsp;
				this.eflags = stepStartEflags;
				this.raiseException(err, stepStartEip);
				steps++;
			} else {
				throw err;
			}
		}
		this.syncEipFromFetch();
		return steps;
	}

	private checkIoPermission(port: number, width: number): void {
		if (!this.pmode) return;
		if ((port === 0x051B || port === 0x051C) && width === 1) return;
		if (!this.v86 && this.cpl <= ((this.eflags >>> 12) & 3)) return;
		if (!this.tr.present || this.tr.limit < 103) {
			throw new CpuException(EXC_GP, 0);
		}
		// TSS IOPB reads are supervisor-level accesses even when invoked from Ring 3 or V86.
		const iopbBase = this.mmu.readLinear16((this.tr.base + 102) >>> 0, false);
		for (let i = 0; i < width; i++) {
			const p = (port + i) & 0xFFFF;
			const byteOff = iopbBase + (p >> 3);
			if (byteOff > this.tr.limit) {
				throw new CpuException(EXC_GP, 0);
			}
			const mask = this.mmu.readLinear8((this.tr.base + byteOff) >>> 0, false);
			if ((mask & (1 << (p & 7))) !== 0) {
				throw new CpuException(EXC_GP, 0);
			}
		}
	}

	private farJump(newCs: number, newIp: number): void {
		if (this.pmode && !this.v86) {
			const selector = newCs & 0xFFFF;
			const gate = tryLoadCallGate(this.descMem, selector, this.gdtr, this.ldtr);
			if (gate) {
				const rpl = selector & 3;
				if (this.cpl > gate.dpl || rpl > gate.dpl) {
					throw new CpuException(EXC_GP, selector & 0xFFFC);
				}
				if (!gate.present) {
					throw new CpuException(EXC_NP, selector & 0xFFFC);
				}
				if ((gate.targetSel & 0xFFFC) === 0) {
					throw new CpuException(EXC_GP, 0);
				}
				const csDesc = loadSegmentDescriptor(this.descMem, gate.targetSel, this.gdtr, this.ldtr);
				if (!isCodeSegment(csDesc)) {
					throw new CpuException(EXC_GP, gate.targetSel & 0xFFFC);
				}
				// Far JMP through a Call Gate cannot elevate privilege.
				if (isConformingCode(csDesc)) {
					if (csDesc.dpl > this.cpl) {
						throw new CpuException(EXC_GP, gate.targetSel & 0xFFFC);
					}
				} else if (csDesc.dpl !== this.cpl) {
					throw new CpuException(EXC_GP, gate.targetSel & 0xFFFC);
				}
				if (!csDesc.present) {
					throw new CpuException(EXC_NP, gate.targetSel & 0xFFFC);
				}
				if (gate.targetOff > csDesc.limit) {
					throw new CpuException(EXC_GP, 0);
				}
				csDesc.selector = (gate.targetSel & 0xFFFC) | (this.cpl & 3);
				this.setSegmentCache(SREG_CS, csDesc);
				this.eip = gate.targetOff;
				return;
			}
		}
		const { desc, newCpl } = loadCodeSegment(
			this.descMem,
			newCs,
			this.cpl,
			this.pmode,
			this.v86,
			this.gdtr,
			this.ldtr,
			false,
		);
		const targetOff = this.op32 ? (newIp >>> 0) : (newIp & 0xFFFF);
		const entering64 = this.isLongModeActive() && Boolean(desc.isLong) && !desc.is32;
		if (this.pmode && !this.v86 && !entering64 && targetOff > desc.limit) {
			throw new CpuException(EXC_GP, 0);
		}
		this.cpl = newCpl;
		this.setSegmentCache(SREG_CS, desc);
		this.eip = targetOff;
		this.checkLongMode64Transition();
	}

	private farCall(newCs: number, newIp: number): void {
		this.syncEipFromFetch();
		if (this.pmode && !this.v86) {
			const selector = newCs & 0xFFFF;
			const gate = tryLoadCallGate(this.descMem, selector, this.gdtr, this.ldtr);
			if (gate) {
				const rpl = selector & 3;
				if (this.cpl > gate.dpl || rpl > gate.dpl) {
					throw new CpuException(EXC_GP, selector & 0xFFFC);
				}
				if (!gate.present) {
					throw new CpuException(EXC_NP, selector & 0xFFFC);
				}
				if ((gate.targetSel & 0xFFFC) === 0) {
					throw new CpuException(EXC_GP, 0);
				}
				const csDesc = loadSegmentDescriptor(this.descMem, gate.targetSel, this.gdtr, this.ldtr);
				if (!isCodeSegment(csDesc) || csDesc.dpl > this.cpl) {
					throw new CpuException(EXC_GP, gate.targetSel & 0xFFFC);
				}
				if (!csDesc.present) {
					throw new CpuException(EXC_NP, gate.targetSel & 0xFFFC);
				}
				if (gate.targetOff > csDesc.limit) {
					throw new CpuException(EXC_GP, 0);
				}

				const oldCs = this.sregs[SREG_CS];
				const oldEip = this.eip >>> 0;
				const conforming = isConformingCode(csDesc);

				if (!conforming && csDesc.dpl < this.cpl) {
					const newCpl = csDesc.dpl;
					const tssStack = readTssStack(this.descMem, this.tr, newCpl);
					const newSsDesc = loadDataSegment(
						this.descMem,
						tssStack.ss,
						newCpl,
						true,
						false,
						this.gdtr,
						this.ldtr,
						true,
					);

					// Copy parameters from the caller's stack before switching stacks.
					const paramCount = gate.paramCount;
					const paramSize = gate.is32 ? 4 : 2;
					const callerStack32 = this.isStack32();
					const callerSp = this.getStackPtr();
					const params: number[] = [];
					for (let i = 0; i < paramCount; i++) {
						const off = callerStack32
							? ((callerSp + i * paramSize) >>> 0)
							: ((callerSp + i * paramSize) & 0xFFFF);
						params.push(gate.is32 ? this.readMem32(SREG_SS, off) : this.readMem16(SREG_SS, off));
					}

					const oldCpl = this.cpl;
					const oldSs = this.sregs[SREG_SS];
					const oldSsCache = this.segCache[SREG_SS];
					const oldEsp = this.regs[REG_ESP] >>> 0;

					try {
						this.cpl = newCpl;
						this.setSegmentCache(SREG_SS, newSsDesc);
						this.regs[REG_ESP] = newSsDesc.is32
							? (tssStack.esp >>> 0)
							: ((this.regs[REG_ESP] & 0xFFFF0000) | (tssStack.esp & 0xFFFF));

						if (gate.is32) {
							this.push32(oldSs);
							this.push32(oldEsp);
							for (let i = paramCount - 1; i >= 0; i--) {
								this.push32(params[i]);
							}
							this.push32(oldCs);
							this.push32(oldEip);
						} else {
							this.push16(oldSs);
							this.push16(oldEsp & 0xFFFF);
							for (let i = paramCount - 1; i >= 0; i--) {
								this.push16(params[i]);
							}
							this.push16(oldCs);
							this.push16(oldEip & 0xFFFF);
						}
					} catch (err) {
						this.cpl = oldCpl;
						this.setSegmentCache(SREG_SS, oldSsCache);
						this.regs[REG_ESP] = oldEsp;
						throw err;
					}

					csDesc.selector = (gate.targetSel & 0xFFFC) | (newCpl & 3);
					this.setSegmentCache(SREG_CS, csDesc);
					this.eip = gate.targetOff;
					return;
				}

				// Same privilege or conforming target code segment.
				if (gate.is32) {
					this.push32(oldCs);
					this.push32(oldEip);
				} else {
					this.push16(oldCs);
					this.push16(oldEip & 0xFFFF);
				}
				csDesc.selector = (gate.targetSel & 0xFFFC) | (this.cpl & 3);
				this.setSegmentCache(SREG_CS, csDesc);
				this.eip = gate.targetOff;
				return;
			}
		}
		const { desc, newCpl } = loadCodeSegment(
			this.descMem,
			newCs,
			this.cpl,
			this.pmode,
			this.v86,
			this.gdtr,
			this.ldtr,
			false,
		);
		const targetOff = this.op32 ? (newIp >>> 0) : (newIp & 0xFFFF);
		const entering64 = this.isLongModeActive() && Boolean(desc.isLong) && !desc.is32;
		if (this.pmode && !this.v86 && !entering64 && targetOff > desc.limit) {
			throw new CpuException(EXC_GP, 0);
		}
		this.pushOp(this.sregs[SREG_CS]);
		this.pushOp(this.op32 ? this.eip : this.ip);
		this.cpl = newCpl;
		this.setSegmentCache(SREG_CS, desc);
		this.eip = targetOff;
		this.checkLongMode64Transition();
	}

	private farRet(popBytes: number): void {
		this.fetchPtr = -1;
		this.fetchEndPtr = -1;
		const newIp = this.popOp();
		const newCs = this.popOp() & 0xFFFF;
		const oldCpl = this.cpl;
		const { desc, newCpl } = loadCodeSegment(
			this.descMem,
			newCs,
			oldCpl,
			this.pmode,
			this.v86,
			this.gdtr,
			this.ldtr,
			true,
		);
		if (popBytes > 0) {
			const sp = this.getStackPtr();
			this.setStackPtr(this.isStack32() ? ((sp + popBytes) >>> 0) : ((sp + popBytes) & 0xFFFF));
		}
		if (this.pmode && !this.v86 && newCpl > oldCpl) {
			const newEsp = this.popOp();
			const newSs = this.popOp() & 0xFFFF;
			const ssDesc = loadDataSegment(
				this.descMem,
				newSs,
				newCpl,
				true,
				false,
				this.gdtr,
				this.ldtr,
				true,
			);
			this.cpl = newCpl;
			this.setSegmentCache(SREG_SS, ssDesc);
			this.setStackPtr(newEsp);
			if (popBytes > 0) {
				const sp = this.getStackPtr();
				this.setStackPtr(this.isStack32() ? ((sp + popBytes) >>> 0) : ((sp + popBytes) & 0xFFFF));
			}
			for (const sIdx of [SREG_ES, SREG_DS, SREG_FS, SREG_GS]) {
				const seg = this.segCache[sIdx];
				if ((seg.selector & 0xFFFC) !== 0 && !isConformingCode(seg) && seg.dpl < newCpl) {
					this.setSegmentCache(sIdx, makeNullSegment(0));
				}
			}
		} else {
			this.cpl = newCpl;
		}
		this.setSegmentCache(SREG_CS, desc);
		this.eip = this.op32 ? (newIp >>> 0) : (newIp & 0xFFFF);
		this.checkLongMode64Transition();
	}

	private in32(port: number): number {
		return this.memory.in32(port) >>> 0;
	}

	private out32(port: number, val: number): void {
		this.memory.out32(port, val >>> 0);
	}

	private requireCpl0(): void {
		if (this.pmode && this.cpl !== 0) {
			throw new CpuException(EXC_GP, 0);
		}
	}

	private execOpcode(op: number): void {
		// Standard ALU block: 0x00..0x3D (ADD, OR, ADC, SBB, AND, SUB, XOR, CMP)
		if ((op & 0xC0) === 0x00 && (op & 0x07) < 6) {
			const aluOp = (op >> 3) & 7;
			const sub = op & 7;
			if (sub === 0) { // rm8, r8
				const m = this.decodeModRm();
				if (aluOp !== 7) this.checkRmwSegment(m);
				const res = this.alu8(aluOp, this.readRm8(m), this.getReg8(m.reg));
				if (aluOp !== 7) this.writeRm8(m, res);
				return;
			}
			if (sub === 1) { // rm16/32, r16/32
				const m = this.decodeModRm();
				if (aluOp !== 7) this.checkRmwSegment(m);
				const res = this.aluOp(aluOp, this.readRmOp(m), this.getRegOp(m.reg));
				if (aluOp !== 7) this.writeRmOp(m, res);
				return;
			}
			if (sub === 2) { // r8, rm8
				const m = this.decodeModRm();
				const res = this.alu8(aluOp, this.getReg8(m.reg), this.readRm8(m));
				if (aluOp !== 7) this.setReg8(m.reg, res);
				return;
			}
			if (sub === 3) { // r16/32, rm16/32
				const m = this.decodeModRm();
				const res = this.aluOp(aluOp, this.getRegOp(m.reg), this.readRmOp(m));
				if (aluOp !== 7) this.setRegOp(m.reg, res);
				return;
			}
			if (sub === 4) { // AL, imm8
				const imm = this.fetch8();
				const res = this.alu8(aluOp, this.al, imm);
				if (aluOp !== 7) this.al = res;
				return;
			}
			if (sub === 5) { // AX/EAX, imm16/32
				const imm = this.fetchOp();
				const cur = this.op32 ? this.eax : this.ax;
				const res = this.aluOp(aluOp, cur, imm);
				if (aluOp !== 7) {
					if (this.op32) this.eax = res;
					else this.ax = res;
				}
				return;
			}
		}

		// INC/DEC r16/r32 (0x40..0x4F)
		if (op >= 0x40 && op <= 0x47) {
			const r = op & 7;
			if (this.op32) this.regs[r] = this.inc32(this.regs[r]);
			else this.setReg16(r, this.inc16(this.getReg16(r)));
			return;
		}
		if (op >= 0x48 && op <= 0x4F) {
			const r = op & 7;
			if (this.op32) this.regs[r] = this.dec32(this.regs[r]);
			else this.setReg16(r, this.dec16(this.getReg16(r)));
			return;
		}

		// PUSH/POP r16/r32 (0x50..0x5F)
		if (op >= 0x50 && op <= 0x57) {
			this.pushOp(this.getRegOp(op & 7));
			return;
		}
		if (op >= 0x58 && op <= 0x5F) {
			this.setRegOp(op & 7, this.popOp());
			return;
		}

		// Jcc rel8 (0x70..0x7F)
		if (op >= 0x70 && op <= 0x7F) {
			const disp = sign8(this.fetch8());
			if (this.testCond(op & 0x0F)) {
				this.branchRel(disp);
			}
			return;
		}

		// XCHG AX/EAX, r16/r32 (0x90..0x97); 0xF3 0x90 is PAUSE
		if (op >= 0x90 && op <= 0x97) {
			const r = op & 7;
			if (r !== 0) {
				const tmp = this.getRegOp(REG_AX);
				this.setRegOp(REG_AX, this.getRegOp(r));
				this.setRegOp(r, tmp);
			} else if (this.repPrefix === 0xF3 && this.cpuCount > 1) {
				// Fast-yield SMP spinlock/AP startup loops after 4 PAUSEs so the peer vCPU runs.
				if (++this.pauseSpinCount >= 4) {
					this.pauseSpinCount = 0;
					this.pauseYield = true;
				}
			}
			return;
		}

		// MOV r8, imm8 (0xB0..0xB7)
		if (op >= 0xB0 && op <= 0xB7) {
			this.setReg8(op & 7, this.fetch8());
			return;
		}

		// MOV r16/r32, imm16/imm32 (0xB8..0xBF)
		if (op >= 0xB8 && op <= 0xBF) {
			this.setRegOp(op & 7, this.fetchOp());
			return;
		}

		switch (op) {
			// Segment PUSH / POP
			case 0x06: this.pushOp(this.sregs[SREG_ES]); return;
			case 0x07: this.loadSegReg(SREG_ES, this.popOp() & 0xFFFF); return;
			case 0x0E: this.pushOp(this.sregs[SREG_CS]); return;
			case 0x16: this.pushOp(this.sregs[SREG_SS]); return;
			case 0x17: this.loadSegReg(SREG_SS, this.popOp() & 0xFFFF); this.irqInhibit = true; return;
			case 0x1E: this.pushOp(this.sregs[SREG_DS]); return;
			case 0x1F: this.loadSegReg(SREG_DS, this.popOp() & 0xFFFF); return;

			// 0x0F two-byte 286/386/486/Pentium prefix
			case 0x0F:
				this.execOpcode0F();
				return;

			// BCD adjust instructions
			case 0x27: { // DAA
				const oldAl = this.al;
				const oldCf = this.getFlag(FLAG_CF);
				let cf = false;
				let af = false;
				if ((this.al & 0x0F) > 9 || this.getFlag(FLAG_AF)) {
					const r = this.al + 6;
					this.al = r & 0xFF;
					cf = oldCf || r > 0xFF;
					af = true;
				}
				if (oldAl > 0x99 || oldCf) {
					this.al = (this.al + 0x60) & 0xFF;
					cf = true;
				}
				this.setSzp8(this.al);
				this.setFlag(FLAG_CF, cf);
				this.setFlag(FLAG_AF, af);
				return;
			}
			case 0x2F: { // DAS
				const oldAl = this.al;
				const oldCf = this.getFlag(FLAG_CF);
				let cf = false;
				let af = false;
				if ((this.al & 0x0F) > 9 || this.getFlag(FLAG_AF)) {
					const r = this.al - 6;
					this.al = r & 0xFF;
					cf = oldCf || r < 0;
					af = true;
				}
				if (oldAl > 0x99 || oldCf) {
					this.al = (this.al - 0x60) & 0xFF;
					cf = true;
				}
				this.setSzp8(this.al);
				this.setFlag(FLAG_CF, cf);
				this.setFlag(FLAG_AF, af);
				return;
			}
			case 0x37: { // AAA
				if ((this.al & 0x0F) > 9 || this.getFlag(FLAG_AF)) {
					this.ax = (this.ax + 0x0106) & 0xFFFF;
					this.setFlag(FLAG_AF, true);
					this.setFlag(FLAG_CF, true);
				} else {
					this.setFlag(FLAG_AF, false);
					this.setFlag(FLAG_CF, false);
				}
				this.al &= 0x0F;
				return;
			}
			case 0x3F: { // AAS
				if ((this.al & 0x0F) > 9 || this.getFlag(FLAG_AF)) {
					this.al = (this.al - 6) & 0xFF;
					this.ah = (this.ah - 1) & 0xFF;
					this.setFlag(FLAG_AF, true);
					this.setFlag(FLAG_CF, true);
				} else {
					this.setFlag(FLAG_AF, false);
					this.setFlag(FLAG_CF, false);
				}
				this.al &= 0x0F;
				return;
			}

			// 80186/386 PUSHA(D) / POPA(D) / BOUND / ARPL / PUSH imm / IMUL imm / INS / OUTS
			case 0x60: { // PUSHA / PUSHAD
				const origSp = this.getRegOp(REG_SP);
				this.pushOp(this.getRegOp(REG_AX));
				this.pushOp(this.getRegOp(REG_CX));
				this.pushOp(this.getRegOp(REG_DX));
				this.pushOp(this.getRegOp(REG_BX));
				this.pushOp(origSp);
				this.pushOp(this.getRegOp(REG_BP));
				this.pushOp(this.getRegOp(REG_SI));
				this.pushOp(this.getRegOp(REG_DI));
				return;
			}
			case 0x61: { // POPA / POPAD
				this.setRegOp(REG_DI, this.popOp());
				this.setRegOp(REG_SI, this.popOp());
				this.setRegOp(REG_BP, this.popOp());
				this.popOp(); // discard SP/ESP
				this.setRegOp(REG_BX, this.popOp());
				this.setRegOp(REG_DX, this.popOp());
				this.setRegOp(REG_CX, this.popOp());
				this.setRegOp(REG_AX, this.popOp());
				return;
			}
			case 0x62: { // BOUND
				const m = this.decodeModRm();
				// a register operand is #UD (EVEX would need AVX-512, which CPUID does not report)
				if (m.mod === 3) throw new CpuException(EXC_UD);
				// an index out of bounds is #BR, a fault: EIP stays on the BOUND
				if (this.op32) {
					const idx = sign32(this.regs[m.reg]);
					const lo = sign32(this.readMem32(m.segIdx, m.off));
					const hi = sign32(this.readMem32(m.segIdx, (m.off + 4) >>> 0));
					if (idx < lo || idx > hi) throw new CpuException(5);
				} else {
					const idx = sign16(this.getReg16(m.reg));
					const lo = sign16(this.readMem16(m.segIdx, m.off));
					const hi = sign16(this.readMem16(m.segIdx, (m.off + 2) & 0xFFFF));
					if (idx < lo || idx > hi) throw new CpuException(5);
				}
				return;
			}
			case 0x63: { // ARPL rm16, r16
				if (!this.pmode || this.v86) {
					throw new CpuException(EXC_UD);
				}
				const m = this.decodeModRm();
				const dst = this.readRm16(m);
				const srcRpl = this.getReg16(m.reg) & 3;
				if ((dst & 3) < srcRpl) {
					this.writeRm16(m, (dst & 0xFFFC) | srcRpl);
					this.setFlag(FLAG_ZF, true);
				} else {
					this.setFlag(FLAG_ZF, false);
				}
				return;
			}
			case 0x68: this.pushOp(this.fetchOp()); return;
			case 0x69: { // IMUL r, rm, imm16/32
				const m = this.decodeModRm();
				if (this.op32) {
					const a = BigInt(sign32(this.readRm32(m)));
					const b = BigInt(sign32(this.fetch32()));
					const res = a * b;
					const r32 = Number(res & 0xFFFFFFFFn) >>> 0;
					this.regs[m.reg] = r32;
					const ov = BigInt(sign32(r32)) !== res;
					this.setFlag(FLAG_CF, ov);
					this.setFlag(FLAG_OF, ov);
				} else {
					const a = sign16(this.readRm16(m));
					const b = sign16(this.fetch16());
					const res = a * b;
					const r16 = res & 0xFFFF;
					this.setReg16(m.reg, r16);
					const ov = sign16(r16) !== res;
					this.setFlag(FLAG_CF, ov);
					this.setFlag(FLAG_OF, ov);
				}
				return;
			}
			case 0x6A: {
				const s = sign8(this.fetch8());
				this.pushOp(this.op32 ? (s >>> 0) : (s & 0xFFFF));
				return;
			}
			case 0x6B: { // IMUL r, rm, imm8
				const m = this.decodeModRm();
				if (this.op32) {
					const a = BigInt(sign32(this.readRm32(m)));
					const b = BigInt(sign8(this.fetch8()));
					const res = a * b;
					const r32 = Number(res & 0xFFFFFFFFn) >>> 0;
					this.regs[m.reg] = r32;
					const ov = BigInt(sign32(r32)) !== res;
					this.setFlag(FLAG_CF, ov);
					this.setFlag(FLAG_OF, ov);
				} else {
					const a = sign16(this.readRm16(m));
					const b = sign8(this.fetch8());
					const res = a * b;
					const r16 = res & 0xFFFF;
					this.setReg16(m.reg, r16);
					const ov = sign16(r16) !== res;
					this.setFlag(FLAG_CF, ov);
					this.setFlag(FLAG_OF, ov);
				}
				return;
			}
			case 0x6C: case 0x6D: case 0x6E: case 0x6F:
				this.execStringOp(op);
				return;

			// Immediate ALU group 0x80..0x83
			case 0x80:
			case 0x82: {
				const m = this.decodeModRm();
				const imm = this.fetch8();
				if (m.reg !== 7) this.checkRmwSegment(m);
				const res = this.alu8(m.reg, this.readRm8(m), imm);
				if (m.reg !== 7) this.writeRm8(m, res);
				return;
			}
			case 0x81: {
				const m = this.decodeModRm();
				const imm = this.fetchOp();
				if (m.reg !== 7) this.checkRmwSegment(m);
				const res = this.aluOp(m.reg, this.readRmOp(m), imm);
				if (m.reg !== 7) this.writeRmOp(m, res);
				return;
			}
			case 0x83: {
				const m = this.decodeModRm();
				const s = sign8(this.fetch8());
				const imm = this.op32 ? (s >>> 0) : (s & 0xFFFF);
				if (m.reg !== 7) this.checkRmwSegment(m);
				const res = this.aluOp(m.reg, this.readRmOp(m), imm);
				if (m.reg !== 7) this.writeRmOp(m, res);
				return;
			}

			// TEST / XCHG / MOV / LEA
			case 0x84: {
				const m = this.decodeModRm();
				this.logic8(this.readRm8(m) & this.getReg8(m.reg));
				return;
			}
			case 0x85: {
				const m = this.decodeModRm();
				if (this.op32) this.logic32(this.readRm32(m) & this.regs[m.reg]);
				else this.logic16(this.readRm16(m) & this.getReg16(m.reg));
				return;
			}
			case 0x86: {
				const m = this.decodeModRm();
				const a = this.readRm8(m);
				const b = this.getReg8(m.reg);
				this.writeRm8(m, b);
				this.setReg8(m.reg, a);
				return;
			}
			case 0x87: {
				const m = this.decodeModRm();
				const a = this.readRmOp(m);
				const b = this.getRegOp(m.reg);
				this.writeRmOp(m, b);
				this.setRegOp(m.reg, a);
				return;
			}
			case 0x88: {
				const m = this.decodeModRm();
				this.writeRm8(m, this.getReg8(m.reg));
				return;
			}
			case 0x89: {
				const m = this.decodeModRm();
				this.writeRmOp(m, this.getRegOp(m.reg));
				return;
			}
			case 0x8A: {
				const m = this.decodeModRm();
				this.setReg8(m.reg, this.readRm8(m));
				return;
			}
			case 0x8B: {
				const m = this.decodeModRm();
				this.setRegOp(m.reg, this.readRmOp(m));
				return;
			}
			case 0x8C: { // MOV rm16/32, Sreg
				const m = this.decodeModRm();
				const s = m.reg & 7;
				if (s >= 6) throw new CpuException(EXC_UD);
				if (m.mod === 3 && this.op32) {
					this.regs[m.rm] = this.sregs[s] & 0xFFFF;
				} else {
					this.writeRm16(m, this.sregs[s]);
				}
				return;
			}
			case 0x8D: { // LEA
				const m = this.decodeModRm();
				if (m.mod === 3) throw new CpuException(EXC_UD);
				this.setRegOp(m.reg, m.off);
				return;
			}
			case 0x8E: { // MOV Sreg, rm16
				const m = this.decodeModRm();
				const s = m.reg & 7;
				if (s === SREG_CS || s >= 6) throw new CpuException(EXC_UD);
				const sel = this.readRm16(m);
				this.loadSegReg(s, sel);
				if (s === SREG_SS) this.irqInhibit = true;
				return;
			}
			case 0x8F: { // POP rm16/32 (compute EA after ESP increment per Intel SDM)
				const val = this.popOp();
				const m = this.decodeModRm();
				this.writeRmOp(m, val);
				return;
			}

			// CBW/CWDE, CWD/CDQ, CALL far, WAIT, PUSHF(D), POPF(D), SAHF, LAHF
			case 0x98:
				if (this.op32) this.eax = sign16(this.ax) >>> 0;
				else this.ax = sign8(this.al) & 0xFFFF;
				return;
			case 0x99:
				if (this.op32) this.edx = (this.eax & 0x80000000) !== 0 ? 0xFFFFFFFF : 0x00000000;
				else this.dx = (this.ax & 0x8000) ? 0xFFFF : 0x0000;
				return;
			case 0x9A: { // CALL ptr16:16 / ptr16:32
				const newIp = this.fetchOp();
				const newCs = this.fetch16();
				this.farCall(newCs, newIp);
				return;
			}
			case 0x9B: { // WAIT / FWAIT
				if ((this.mmu.cr0 & (0x02 | CR0_TS)) === (0x02 | CR0_TS)) {
					throw new CpuException(7);
				}
				return;
			}
			case 0x9C: // PUSHF / PUSHFD
				if (this.op32) this.push32(this.eflags & ~(FLAG_VM | FLAG_RF));
				else this.push16(this.flags);
				return;
			case 0x9D: { // POPF / POPFD
				const raw = this.op32 ? this.pop32() : ((this.eflags & 0xFFFF0000) | this.pop16());
				let mask = this.op32 ? (EFLAGS_MASK & ~(FLAG_VM | FLAG_RF)) : FLAGS_MASK_16;
				if (this.pmode) {
					const iopl = (this.eflags & FLAG_IOPL_MASK) >>> 12;
					if (this.cpl > 0) mask &= ~FLAG_IOPL_MASK;
					if (this.cpl > iopl) mask &= ~FLAG_IF;
				}
				this.eflags = ((this.eflags & ~mask) | (raw & mask) | FLAGS_FIXED_ON) >>> 0;
				return;
			}
			case 0x9E: { // SAHF
				const mask = FLAG_SF | FLAG_ZF | FLAG_AF | FLAG_PF | FLAG_CF;
				this.eflags = ((this.eflags & ~mask) | (this.ah & mask) | FLAGS_FIXED_ON) >>> 0;
				return;
			}
			case 0x9F: this.ah = this.eflags & 0xFF; return;

			// Direct moffs MOV
			case 0xA0: {
				const off = this.addr32 ? this.fetch32() : this.fetch16();
				this.al = this.readMem8(this.dataSegIdx(SREG_DS), off);
				return;
			}
			case 0xA1: {
				const off = this.addr32 ? this.fetch32() : this.fetch16();
				const seg = this.dataSegIdx(SREG_DS);
				if (this.op32) this.eax = this.readMem32(seg, off);
				else this.ax = this.readMem16(seg, off);
				return;
			}
			case 0xA2: {
				const off = this.addr32 ? this.fetch32() : this.fetch16();
				this.writeMem8(this.dataSegIdx(SREG_DS), off, this.al);
				return;
			}
			case 0xA3: {
				const off = this.addr32 ? this.fetch32() : this.fetch16();
				const seg = this.dataSegIdx(SREG_DS);
				if (this.op32) this.writeMem32(seg, off, this.eax);
				else this.writeMem16(seg, off, this.ax);
				return;
			}

			// String ops
			case 0xA4: case 0xA5: case 0xA6: case 0xA7:
			case 0xAA: case 0xAB: case 0xAC: case 0xAD:
			case 0xAE: case 0xAF:
				this.execStringOp(op);
				return;

			// TEST AL/AX/EAX, imm
			case 0xA8: this.logic8(this.al & this.fetch8()); return;
			case 0xA9:
				if (this.op32) this.logic32(this.eax & this.fetch32());
				else this.logic16(this.ax & this.fetch16());
				return;

			// Shift/rotate by imm8 (80186+)
			case 0xC0: {
				const m = this.decodeModRm();
				const cnt = this.fetch8();
				this.writeRm8(m, this.shift8(m.reg, this.readRm8(m), cnt));
				return;
			}
			case 0xC1: {
				const m = this.decodeModRm();
				const cnt = this.fetch8();
				if (this.op32) this.writeRm32(m, this.shift32(m.reg, this.readRm32(m), cnt));
				else this.writeRm16(m, this.shift16(m.reg, this.readRm16(m), cnt));
				return;
			}

			// RET / LES / LDS / MOV rm, imm / ENTER / LEAVE / RETF / INT / IRET
			case 0xC2: {
				const imm = this.fetch16();
				this.fetchPtr = -1;
				this.fetchEndPtr = -1;
				this.eip = this.maskIp(this.popOp());
				const sp = this.getStackPtr();
				this.setStackPtr(this.isStack32() ? ((sp + imm) >>> 0) : ((sp + imm) & 0xFFFF));
				return;
			}
			case 0xC3:
				this.fetchPtr = -1;
				this.fetchEndPtr = -1;
				this.eip = this.maskIp(this.popOp());
				return;
			case 0xC4: { // LES, or VEX in protected mode when the next byte has mod 3
				if (this.tryVex(0xC4)) return;
				const m = this.decodeModRm();
				if (m.mod === 3) throw new CpuException(EXC_UD);
				const off = this.op32 ? this.readMem32(m.segIdx, m.off) : this.readMem16(m.segIdx, m.off);
				const sel = this.readMem16(m.segIdx, (m.off + (this.op32 ? 4 : 2)) >>> 0);
				this.loadSegReg(SREG_ES, sel);
				this.setRegOp(m.reg, off);
				return;
			}
			case 0xC5: { // LDS, or VEX
				if (this.tryVex(0xC5)) return;
				const m = this.decodeModRm();
				if (m.mod === 3) throw new CpuException(EXC_UD);
				const off = this.op32 ? this.readMem32(m.segIdx, m.off) : this.readMem16(m.segIdx, m.off);
				const sel = this.readMem16(m.segIdx, (m.off + (this.op32 ? 4 : 2)) >>> 0);
				this.loadSegReg(SREG_DS, sel);
				this.setRegOp(m.reg, off);
				return;
			}
			case 0xC6: {
				const m = this.decodeModRm();
				this.writeRm8(m, this.fetch8());
				return;
			}
			case 0xC7: {
				const m = this.decodeModRm();
				this.writeRmOp(m, this.fetchOp());
				return;
			}
			case 0xC8: { // ENTER
				const alloc = this.fetch16();
				const level = this.fetch8() & 0x1F;
				const s32 = this.isStack32();
				this.pushOp(this.getRegOp(REG_BP));
				const frameTemp = this.getStackPtr();
				const step = this.op32 ? 4 : 2;
				if (level > 0) {
					let bp = s32 ? this.ebp : this.bp;
					for (let i = 1; i < level; i++) {
						bp = s32 ? ((bp - step) >>> 0) : ((bp - step) & 0xFFFF);
						this.pushOp(this.op32 ? this.readMem32(SREG_SS, bp) : this.readMem16(SREG_SS, bp));
					}
					this.pushOp(frameTemp);
				}
				const sp = s32 ? ((this.getStackPtr() - alloc) >>> 0) : ((this.getStackPtr() - alloc) & 0xFFFF);
				// ENTER ends with a write check of the new top of stack, so a frame that runs into
				// an unmapped page faults here (pushes already stored, ESP and EBP unchanged)
				if (this.pmode && (this.mmu.cr0 & CR0_PG) !== 0) {
					const user = this.v86 || this.cpl === 3;
					const lin = this.v86 ? ((this.sregs[SREG_SS] << 4) + sp) >>> 0 : this.linearAddr(SREG_SS, sp);
					this.mmu.translateLinear(lin, true, user);
				}
				this.setRegOp(REG_BP, frameTemp);
				this.setStackPtr(sp);
				return;
			}
			case 0xC9: { // LEAVE
				this.setStackPtr(this.isStack32() ? this.ebp : this.bp);
				this.setRegOp(REG_BP, this.popOp());
				return;
			}
			case 0xCA: this.farRet(this.fetch16()); return;
			case 0xCB: this.farRet(0); return;
			case 0xCC: this.softwareInterrupt(3, true); return;
			case 0xCD: {
				const vec = this.fetch8();
				// Windows 3.1 KRNL386 calls INT 2Fh AX=1689h in a tight idle loop.
				// Halt once before dispatching so the CPU sleeps until the next IRQ,
				// then executes INT 2Fh normally upon wakeup.
				if (
					vec === 0x2F &&
					(this.regs[REG_EAX] & 0xFFFF) === 0x1689 &&
					(this.eflags & FLAG_IF) !== 0 &&
					!this.memory.hasPendingIrq() &&
					!(this.localApic !== null && this.localApic.hasPendingInterrupt())
				) {
					if (!this.idleHaltResume) {
						this.idleHaltResume = true;
						this.fetchPtr = -1;
						this.fetchEndPtr = -1;
						this.eip = ((this.eip - 2) >>> 0) & (this.op32 ? 0xFFFFFFFF : 0xFFFF);
						this.halted = true;
						return;
					}
					this.idleHaltResume = false;
				}
				this.softwareInterrupt(vec, true);
				return;
			}
			case 0xCE: if (this.getFlag(FLAG_OF)) this.softwareInterrupt(4, true); return;
			case 0xCF: { // IRET / IRETD
				this.fetchPtr = -1;
				this.fetchEndPtr = -1;
				if (!this.pmode) {
					if (this.op32) {
						this.eip = this.pop32();
						this.cs = this.pop32() & 0xFFFF;
						this.eflags = ((this.pop32() & (EFLAGS_MASK & ~FLAG_VM)) | FLAGS_FIXED_ON) >>> 0;
					} else {
						this.ip = this.pop16();
						this.cs = this.pop16();
						this.flags = this.pop16();
					}
					return;
				}
				if (this.v86) {
					const iopl = (this.eflags & FLAG_IOPL_MASK) >>> 12;
					if (iopl < 3) throw new CpuException(EXC_GP, 0);
					const newIp = this.op32 ? this.pop32() : this.pop16();
					const newCs = (this.op32 ? this.pop32() : this.pop16()) & 0xFFFF;
					const rawFlags = this.op32 ? this.pop32() : ((this.eflags & 0xFFFF0000) | this.pop16());
					const mask = (this.op32 ? EFLAGS_MASK : FLAGS_MASK_16) & ~(FLAG_IOPL_MASK | FLAG_VM);
					this.eflags = ((this.eflags & ~mask) | (rawFlags & mask) | FLAGS_FIXED_ON) >>> 0;
					this.setSegmentCache(SREG_CS, makeRealModeSegment(newCs, 3));
					this.eip = newIp & 0xFFFF;
					return;
				}
				performProtectedIret(this, this.op32, EFLAGS_MASK, FLAGS_FIXED_ON);
				this.checkLongMode64Transition();
				return;
			}

			// Shift/rotate by 1 or CL
			case 0xD0: {
				const m = this.decodeModRm();
				this.writeRm8(m, this.shift8(m.reg, this.readRm8(m), 1));
				return;
			}
			case 0xD1: {
				const m = this.decodeModRm();
				if (this.op32) this.writeRm32(m, this.shift32(m.reg, this.readRm32(m), 1));
				else this.writeRm16(m, this.shift16(m.reg, this.readRm16(m), 1));
				return;
			}
			case 0xD2: {
				const m = this.decodeModRm();
				this.writeRm8(m, this.shift8(m.reg, this.readRm8(m), this.cl));
				return;
			}
			case 0xD3: {
				const m = this.decodeModRm();
				if (this.op32) this.writeRm32(m, this.shift32(m.reg, this.readRm32(m), this.cl));
				else this.writeRm16(m, this.shift16(m.reg, this.readRm16(m), this.cl));
				return;
			}

			// AAM / AAD / SALC / XLAT
			case 0xD4: { // AAM
				const base = this.fetch8();
				if (base === 0) throw new CpuException(EXC_DE);
				const al = this.al;
				this.ah = Math.floor(al / base) & 0xFF;
				this.al = (al % base) & 0xFF;
				this.setSzp8(this.al);
				return;
			}
			case 0xD5: { // AAD
				const base = this.fetch8();
				this.al = (this.al + this.ah * base) & 0xFF;
				this.ah = 0;
				this.setSzp8(this.al);
				return;
			}
			case 0xD6: { // SALC
				this.al = this.getFlag(FLAG_CF) ? 0xFF : 0x00;
				return;
			}
			case 0xD7: { // XLAT
				const off = this.addr32
					? ((this.ebx + this.al) >>> 0)
					: ((this.bx + this.al) & 0xFFFF);
				this.al = this.readMem8(this.dataSegIdx(SREG_DS), off);
				return;
			}

			// x87 FPU escape opcodes (0xD8..0xDF)
			case 0xD8: case 0xD9: case 0xDA: case 0xDB:
			case 0xDC: case 0xDD: case 0xDE: case 0xDF: {
				if ((this.mmu.cr0 & (0x04 | CR0_TS)) !== 0) {
					throw new CpuException(7);
				}
				const m = this.decodeModRm();
				const modrm = (m.mod << 6) | (m.reg << 3) | m.rm;
				const mem: X87MemAccess | undefined = m.mod !== 3 ? {
					readBytes: (offset: number, length: number): Uint8Array => {
						const out = new Uint8Array(length);
						for (let i = 0; i < length; i++) {
							out[i] = this.readMem8(m.segIdx, (m.off + offset + i) >>> 0);
						}
						return out;
					},
					writeBytes: (offset: number, data: Uint8Array): void => {
						for (let i = 0; i < data.length; i++) {
							this.writeMem8(m.segIdx, (m.off + offset + i) >>> 0, data[i]);
						}
					},
				} : undefined;
				this.syncEipFromFetch();
				const res = this.x87.execX87(op, modrm, {
					mem,
					eflags: this.eflags,
					is32Bit: this.op32,
					isProtected: (this.mmu.cr0 & CR0_PE) !== 0,
					cs: this.cs,
					ds: this.sregs[m.segIdx],
					ip: this.eip >>> 0,
					dp: m.off >>> 0,
					setFlags: (f) => {
						this.setFlag(FLAG_ZF, f.zf);
						this.setFlag(FLAG_PF, f.pf);
						this.setFlag(FLAG_CF, f.cf);
						this.setFlag(FLAG_OF, false);
						this.setFlag(FLAG_SF, false);
						this.setFlag(FLAG_AF, false);
					},
					setAx: (ax) => {
						this.ax = ax & 0xFFFF;
					},
				});
				if (res.ud) throw new CpuException(6);
				this.fpuControlWord = this.x87.cw & 0xFFFF;
				this.fpuStatusWord = this.x87.getStatusWord() & 0xFFFF;
				this.fpuTagWord = this.x87.tw & 0xFFFF;
				return;
			}

			// LOOP / JCXZ / JECXZ
			case 0xE0: { // LOOPNE
				const disp = sign8(this.fetch8());
				let cnt: number;
				if (this.addr32) {
					cnt = (this.ecx - 1) >>> 0;
					this.ecx = cnt;
				} else {
					cnt = (this.cx - 1) & 0xFFFF;
					this.cx = cnt;
				}
				if (cnt !== 0 && !this.getFlag(FLAG_ZF)) {
					this.branchRel(disp);
				}
				return;
			}
			case 0xE1: { // LOOPE
				const disp = sign8(this.fetch8());
				let cnt: number;
				if (this.addr32) {
					cnt = (this.ecx - 1) >>> 0;
					this.ecx = cnt;
				} else {
					cnt = (this.cx - 1) & 0xFFFF;
					this.cx = cnt;
				}
				if (cnt !== 0 && this.getFlag(FLAG_ZF)) {
					this.branchRel(disp);
				}
				return;
			}
			case 0xE2: { // LOOP
				const disp = sign8(this.fetch8());
				let cnt: number;
				if (this.addr32) {
					cnt = (this.ecx - 1) >>> 0;
					this.ecx = cnt;
				} else {
					cnt = (this.cx - 1) & 0xFFFF;
					this.cx = cnt;
				}
				if (cnt !== 0) {
					this.branchRel(disp);
				}
				return;
			}
			case 0xE3: { // JCXZ / JECXZ
				const disp = sign8(this.fetch8());
				const cnt = this.addr32 ? this.ecx : this.cx;
				if (cnt === 0) {
					this.branchRel(disp);
				}
				return;
			}

			// IN / OUT
			case 0xE4: {
				const port = this.fetch8();
				this.checkIoPermission(port, 1);
				this.al = this.memory.in8(port);
				return;
			}
			case 0xE5: {
				const port = this.fetch8();
				this.checkIoPermission(port, this.op32 ? 4 : 2);
				if (this.op32) this.eax = this.in32(port);
				else this.ax = this.memory.in16(port);
				return;
			}
			case 0xE6: {
				const port = this.fetch8();
				this.checkIoPermission(port, 1);
				this.memory.out8(port, this.al);
				return;
			}
			case 0xE7: {
				const port = this.fetch8();
				this.checkIoPermission(port, this.op32 ? 4 : 2);
				if (this.op32) this.out32(port, this.eax);
				else this.memory.out16(port, this.ax);
				return;
			}
			case 0xEC: {
				const port = this.dx;
				this.checkIoPermission(port, 1);
				this.al = this.memory.in8(port);
				return;
			}
			case 0xED: {
				const port = this.dx;
				if (port === 0x5658 && this.op32 && this.memory.vmportHandler && (this.eax >>> 0) === 0x564D5868) {
					if (this.memory.vmportHandler(this)) return;
				}
				this.checkIoPermission(port, this.op32 ? 4 : 2);
				if (this.op32) this.eax = this.in32(port);
				else this.ax = this.memory.in16(port);
				return;
			}
			case 0xEE: {
				const port = this.dx;
				this.checkIoPermission(port, 1);
				this.memory.out8(port, this.al);
				return;
			}
			case 0xEF: {
				const port = this.dx;
				if (port === 0x5658 && this.op32 && this.memory.vmportHandler && (this.eax >>> 0) === 0x564D5868) {
					if (this.memory.vmportHandler(this)) return;
				}
				this.checkIoPermission(port, this.op32 ? 4 : 2);
				if (this.op32) this.out32(port, this.eax);
				else this.memory.out16(port, this.ax);
				return;
			}

			// CALL / JMP
			case 0xE8: { // CALL rel16/rel32
				const disp = this.op32 ? sign32(this.fetch32()) : sign16(this.fetch16());
				this.syncEipFromFetch();
				this.pushOp(this.op32 ? this.eip : this.ip);
				this.eip = this.maskIp(this.eip + disp);
				return;
			}
			case 0xE9: { // JMP rel16/rel32
				const disp = this.op32 ? sign32(this.fetch32()) : sign16(this.fetch16());
				this.branchRel(disp);
				return;
			}
			case 0xEA: { // JMP ptr16:16 / ptr16:32
				const newIp = this.fetchOp();
				const newCs = this.fetch16();
				this.farJump(newCs, newIp);
				return;
			}
			case 0xEB: { // JMP rel8
				const disp = sign8(this.fetch8());
				this.branchRel(disp);
				return;
			}

			// HLT / CMC / Flag ops
			case 0xF4:
				this.requireCpl0();
				this.halted = true;
				return;
			case 0xF5: this.setFlag(FLAG_CF, !this.getFlag(FLAG_CF)); return;
			case 0xF8: this.setFlag(FLAG_CF, false); return;
			case 0xF9: this.setFlag(FLAG_CF, true); return;
			case 0xFA: { // CLI
				if (this.pmode && this.cpl > ((this.eflags & FLAG_IOPL_MASK) >>> 12)) {
					throw new CpuException(EXC_GP, 0);
				}
				this.setFlag(FLAG_IF, false);
				return;
			}
			case 0xFB: { // STI
				if (this.pmode && this.cpl > ((this.eflags & FLAG_IOPL_MASK) >>> 12)) {
					throw new CpuException(EXC_GP, 0);
				}
				this.setFlag(FLAG_IF, true);
				this.irqInhibit = true;
				return;
			}
			case 0xFC: this.setFlag(FLAG_DF, false); return;
			case 0xFD: this.setFlag(FLAG_DF, true); return;

			// Unary Group 3 (0xF6 / 0xF7)
			case 0xF6: {
				const m = this.decodeModRm();
				const v = this.readRm8(m);
				switch (m.reg) {
					case 0:
					case 1:
						this.logic8(v & this.fetch8());
						return;
					case 2:
						this.writeRm8(m, (~v) & 0xFF);
						return;
					case 3:
						this.writeRm8(m, this.sub8(0, v, 0));
						return;
					case 4: { // MUL r/m8
						const res = this.al * v;
						this.ax = res & 0xFFFF;
						const ov = (res >> 8) !== 0;
						this.setFlag(FLAG_CF, ov);
						this.setFlag(FLAG_OF, ov);
						return;
					}
					case 5: { // IMUL r/m8
						const res = sign8(this.al) * sign8(v);
						this.ax = res & 0xFFFF;
						const ov = sign8(this.al) !== res;
						this.setFlag(FLAG_CF, ov);
						this.setFlag(FLAG_OF, ov);
						return;
					}
					case 6: { // DIV r/m8
						if (v === 0) throw new CpuException(EXC_DE);
						const q = Math.floor(this.ax / v);
						if (q > 0xFF) throw new CpuException(EXC_DE);
						const r = this.ax % v;
						this.al = q;
						this.ah = r;
						return;
					}
					case 7: { // IDIV r/m8
						const sv = sign8(v);
						if (sv === 0) throw new CpuException(EXC_DE);
						const num = sign16(this.ax);
						const q = Math.trunc(num / sv);
						if (q < -128 || q > 127) throw new CpuException(EXC_DE);
						const r = num - q * sv;
						this.al = q & 0xFF;
						this.ah = r & 0xFF;
						return;
					}
				}
				return;
			}
			case 0xF7: {
				const m = this.decodeModRm();
				if (!this.op32) {
					const v = this.readRm16(m);
					switch (m.reg) {
						case 0:
						case 1:
							this.logic16(v & this.fetch16());
							return;
						case 2:
							this.writeRm16(m, (~v) & 0xFFFF);
							return;
						case 3:
							this.writeRm16(m, this.sub16(0, v, 0));
							return;
						case 4: { // MUL r/m16
							const res = this.ax * v;
							this.ax = res & 0xFFFF;
							this.dx = (res >>> 16) & 0xFFFF;
							const ov = this.dx !== 0;
							this.setFlag(FLAG_CF, ov);
							this.setFlag(FLAG_OF, ov);
							return;
						}
						case 5: { // IMUL r/m16
							const res = sign16(this.ax) * sign16(v);
							this.ax = res & 0xFFFF;
							this.dx = (res >> 16) & 0xFFFF;
							const ov = sign16(this.ax) !== res;
							this.setFlag(FLAG_CF, ov);
							this.setFlag(FLAG_OF, ov);
							return;
						}
						case 6: { // DIV r/m16
							if (v === 0) throw new CpuException(EXC_DE);
							const num = ((this.dx << 16) >>> 0) + this.ax;
							const q = Math.floor(num / v);
							if (q > 0xFFFF) throw new CpuException(EXC_DE);
							const r = num % v;
							this.ax = q;
							this.dx = r;
							return;
						}
						case 7: { // IDIV r/m16
							const sv = sign16(v);
							if (sv === 0) throw new CpuException(EXC_DE);
							const num = (sign16(this.dx) * 65536) + this.ax;
							const q = Math.trunc(num / sv);
							if (q < -32768 || q > 32767) throw new CpuException(EXC_DE);
							const r = num - q * sv;
							this.ax = q & 0xFFFF;
							this.dx = r & 0xFFFF;
							return;
						}
					}
					return;
				}

				// 32-bit Group 3
				const v = this.readRm32(m);
				switch (m.reg) {
					case 0:
					case 1:
						this.logic32(v & this.fetch32());
						return;
					case 2:
						this.writeRm32(m, (~v) >>> 0);
						return;
					case 3:
						this.writeRm32(m, this.sub32(0, v, 0));
						return;
					case 4: { // MUL r/m32
						const res = BigInt(this.eax) * BigInt(v);
						this.eax = Number(res & 0xFFFFFFFFn) >>> 0;
						this.edx = Number((res >> 32n) & 0xFFFFFFFFn) >>> 0;
						const ov = this.edx !== 0;
						this.setFlag(FLAG_CF, ov);
						this.setFlag(FLAG_OF, ov);
						return;
					}
					case 5: { // IMUL r/m32
						const res = BigInt(sign32(this.eax)) * BigInt(sign32(v));
						this.eax = Number(res & 0xFFFFFFFFn) >>> 0;
						this.edx = Number((res >> 32n) & 0xFFFFFFFFn) >>> 0;
						const ov = BigInt(sign32(this.eax)) !== res;
						this.setFlag(FLAG_CF, ov);
						this.setFlag(FLAG_OF, ov);
						return;
					}
					case 6: { // DIV r/m32
						if (v === 0) throw new CpuException(EXC_DE);
						const num = (BigInt(this.edx) << 32n) | BigInt(this.eax);
						const bv = BigInt(v);
						const q = num / bv;
						if (q > 0xFFFFFFFFn) throw new CpuException(EXC_DE);
						const r = num % bv;
						this.eax = Number(q) >>> 0;
						this.edx = Number(r) >>> 0;
						return;
					}
					case 7: { // IDIV r/m32
						const sv = sign32(v);
						if (sv === 0) throw new CpuException(EXC_DE);
						const num = (BigInt(sign32(this.edx)) << 32n) | BigInt(this.eax);
						const bsv = BigInt(sv);
						const q = num / bsv;
						if (q < -2147483648n || q > 2147483647n) throw new CpuException(EXC_DE);
						const r = num - q * bsv;
						this.eax = Number(q & 0xFFFFFFFFn) >>> 0;
						this.edx = Number(r & 0xFFFFFFFFn) >>> 0;
						return;
					}
				}
				return;
			}

			// Group 4 (0xFE) + DOSBox HLE Callback Trap (0xFE 0x38 <id>)
			case 0xFE: {
				this.syncEipFromFetch();
				const peek = this.readMem8(SREG_CS, this.eip);
				if (peek === 0x38) {
					this.fetch8(); // consume 0x38
					const cbId = this.fetch8();
					this.memory.invokeCallback(cbId, this);
					return;
				}
				const m = this.decodeModRm();
				if (m.reg === 0) {
					this.writeRm8(m, this.inc8(this.readRm8(m)));
				} else if (m.reg === 1) {
					this.writeRm8(m, this.dec8(this.readRm8(m)));
				} else {
					throw new CpuException(EXC_UD);
				}
				return;
			}

			// Group 5 (0xFF)
			case 0xFF: {
				const m = this.decodeModRm();
				switch (m.reg) {
					case 0:
						if (this.op32) this.writeRm32(m, this.inc32(this.readRm32(m)));
						else this.writeRm16(m, this.inc16(this.readRm16(m)));
						return;
					case 1:
						if (this.op32) this.writeRm32(m, this.dec32(this.readRm32(m)));
						else this.writeRm16(m, this.dec16(this.readRm16(m)));
						return;
					case 2: { // CALL r/m16/32
						const target = this.readRmOp(m);
						this.syncEipFromFetch();
						this.pushOp(this.op32 ? this.eip : this.ip);
						this.eip = this.maskIp(target);
						return;
					}
					case 3: { // CALL m16:16 / m16:32
						const newIp = this.op32 ? this.readMem32(m.segIdx, m.off) : this.readMem16(m.segIdx, m.off);
						const newCs = this.readMem16(m.segIdx, (m.off + (this.op32 ? 4 : 2)) >>> 0);
						this.farCall(newCs, newIp);
						return;
					}
					case 4: // JMP r/m16/32
						this.fetchPtr = -1;
						this.fetchEndPtr = -1;
						this.eip = this.maskIp(this.readRmOp(m));
						return;
					case 5: { // JMP m16:16 / m16:32
						const newIp = this.op32 ? this.readMem32(m.segIdx, m.off) : this.readMem16(m.segIdx, m.off);
						const newCs = this.readMem16(m.segIdx, (m.off + (this.op32 ? 4 : 2)) >>> 0);
						this.farJump(newCs, newIp);
						return;
					}
					case 6: // PUSH r/m16/32
						this.pushOp(this.readRmOp(m));
						return;
					default:
						throw new CpuException(EXC_UD);
				}
			}

			default:
				throw new CpuException(EXC_UD);
		}
	}

	private vexHost: VexHost | null = null;
	private vexM: ModRmResult | null = null;

	private tryVex(b0: number): boolean {
		if (!this.pmode || this.v86) return false;
		this.syncEipFromFetch();
		const save = this.eip;
		const b1 = this.fetch8();
		if ((b1 & 0xC0) !== 0xC0) {
			this.fetchPtr = -1;
			this.fetchEndPtr = -1;
			this.eip = save;
			return false;
		}
		if (this.has66Prefix || this.repPrefix !== 0) throw new CpuException(EXC_UD);
		vexExecute(this.vexHost ??= this.makeVexHost(), b0, b1);
		return true;
	}

	private makeVexHost(): VexHost {
		// eslint-disable-next-line @typescript-eslint/no-this-alias
		const c = this;
		const off = (k: number): number => (c.vexM!.off + k) >>> 0;
		return {
			vlo: this.simd.xmmBytes,
			vhi: this.ymm.data,
			vhiBase: 16,
			vhiStride: 32,
			mode64: false,
			avxUsable: () => (c.mmu.cr4 & (1 << 18)) !== 0 && (c.xsaveState.xcr0 & 6n) === 6n,
			cr0Ts: () => (c.mmu.cr0 & 8) !== 0,
			getMxcsr: () => c.simd.mxcsr,
			setMxcsr: (v: number) => { c.simd.mxcsr = v >>> 0; },
			gpr32: (r: number) => c.regs[r & 7] >>> 0,
			setGpr32: (r: number, v: number) => { c.regs[r & 7] = v >>> 0; },
			gpr64: (r: number) => BigInt(c.regs[r & 7] >>> 0),
			setGpr64: (r: number, v: bigint) => { c.regs[r & 7] = Number(v & 0xFFFFFFFFn) >>> 0; },
			getFlags: () => c.eflags & 0x8D5,
			setFlags: (v: number) => { c.eflags = ((c.eflags & ~0x8D5) | (v & 0x8D5)) >>> 0; },
			fetch8: () => c.fetch8(),
			decodeMem: () => {
				c.eip = (c.eip - 1) >>> 0;
				c.vexM = c.decodeModRm();
			},
			decodeVsib: (modrm: number): number => {
				const sib = c.fetch8();
				const mod = modrm >>> 6;
				const base = sib & 7;
				let o = 0;
				let seg = SREG_DS;
				if (mod === 0 && base === 5) o = c.fetch32();
				else {
					o = c.regs[base] >>> 0;
					if (base === REG_ESP || base === REG_EBP) seg = SREG_SS;
					if (mod === 1) o = (o + ((c.fetch8() << 24) >> 24)) >>> 0;
					else if (mod === 2) o = (o + c.fetch32()) >>> 0;
				}
				const m = c.modrm;
				m.mod = mod;
				m.reg = 0;
				m.rm = 4;
				m.segIdx = c.segOverride >= 0 ? c.segOverride : seg;
				m.off = o >>> 0;
				c.vexM = m;
				return sib;
			},
			useRdi: () => {
				const m = c.modrm;
				m.mod = 0;
				m.segIdx = c.segOverride >= 0 ? c.segOverride : SREG_DS;
				m.off = c.addr32 ? c.regs[REG_EDI] >>> 0 : c.regs[REG_EDI] & 0xFFFF;
				c.vexM = m;
			},
			memRead: (k: number, dst: Uint8Array, d: number, len: number) => {
				const seg = c.vexM!.segIdx;
				let i = 0;
				for (; i + 4 <= len; i += 4) {
					const v = c.readMem32(seg, off(k + i));
					dst[d + i] = v & 0xFF;
					dst[d + i + 1] = (v >>> 8) & 0xFF;
					dst[d + i + 2] = (v >>> 16) & 0xFF;
					dst[d + i + 3] = v >>> 24;
				}
				for (; i < len; i++) dst[d + i] = c.readMem8(seg, off(k + i));
			},
			memWrite: (k: number, src: Uint8Array, d: number, len: number) => {
				const seg = c.vexM!.segIdx;
				let i = 0;
				for (; i + 4 <= len; i += 4) {
					c.writeMem32(seg, off(k + i), (src[d + i] | (src[d + i + 1] << 8) | (src[d + i + 2] << 16) | (src[d + i + 3] << 24)) >>> 0);
				}
				for (; i < len; i++) c.writeMem8(seg, off(k + i), src[d + i]);
			},
			memLinear: () => c.linearAddr(c.vexM!.segIdx, c.vexM!.off),
			fault: (v: number): never => { throw new CpuException(v, v === EXC_GP ? 0 : null); },
			simdFault: (): never => { throw new CpuException((c.mmu.cr4 & (1 << 10)) !== 0 ? 19 : EXC_UD); },
			legacyUsable: (mmx: boolean) => (c.mmu.cr0 & 4) === 0 && (mmx || (c.mmu.cr4 & (1 << 9)) !== 0),
			mm: this.x87.mmBytes,
			// setMm64 makes the x87 to MMX switch; the value written back is unchanged
			mmxEnter: () => { c.x87.setMm64(0, c.x87.getMm64(0)); },
		};
	}

	// mandatory SSE prefix as VEX.pp: F3 and F2 win over 66
	private legacySimdPrefix(): number {
		return this.repPrefix === 0xF3 ? 2 : this.repPrefix === 0xF2 ? 3 : this.has66Prefix ? 1 : 0;
	}

	// 0F 38 opcodes on general registers; false leaves the opcode to the SSE executor
	private exec38Gpr(op: number): boolean {
		if (op === 0xF0 || op === 0xF1) {
			const m = this.decodeModRm();
			if (this.repPrefix === 0xF2) {
				// CRC32 r32, r/m8 (F0) or r/m16/32 (F1)
				const size = op === 0xF0 ? 1 : this.op32 ? 4 : 2;
				const v = size === 1 ? this.readRm8(m) : size === 2 ? this.readRm16(m) : this.readRm32(m);
				this.regs[m.reg] = crc32c(this.regs[m.reg] >>> 0, v, size);
				return true;
			}
			// MOVBE
			if (this.repPrefix !== 0 || m.mod === 3) throw new CpuException(EXC_UD);
			const swap = (v: number): number => this.op32
				? (((v & 0xFF) << 24) | ((v & 0xFF00) << 8) | ((v >>> 8) & 0xFF00) | (v >>> 24)) >>> 0
				: ((v & 0xFF) << 8) | ((v >>> 8) & 0xFF);
			if (op === 0xF0) this.setRegOp(m.reg, swap(this.readRmOp(m)));
			else this.writeRmOp(m, swap(this.getRegOp(m.reg)));
			return true;
		}
		if (op === 0xF6) {
			// ADCX (66) / ADOX (F3): 32-bit outside 64-bit mode, the 66 is not an operand size
			if (this.repPrefix === 0xF2 || (this.repPrefix === 0 && !this.has66Prefix)) throw new CpuException(EXC_UD);
			const m = this.decodeModRm();
			const flag = this.repPrefix === 0xF3 ? FLAG_OF : FLAG_CF;
			const s = (this.regs[m.reg] >>> 0) + this.readRm32(m) + (this.getFlag(flag) ? 1 : 0);
			this.regs[m.reg] = s >>> 0;
			this.setFlag(flag, s > 0xFFFFFFFF);
			return true;
		}
		if (op === 0x82) {
			// INVPCID (66): the type register is 32 bits outside 64-bit mode
			if (!this.has66Prefix || this.repPrefix !== 0) throw new CpuException(EXC_UD);
			const m = this.decodeModRm();
			if (m.mod === 3) throw new CpuException(EXC_UD);
			this.requireCpl0();
			const type = this.regs[m.reg] >>> 0;
			const pcid = this.readMem32(m.segIdx, m.off);
			const hi = this.readMem32(m.segIdx, (m.off + 4) >>> 0);
			const lin = this.readMem32(m.segIdx, (m.off + 8) >>> 0);
			if (type > 3 || (pcid & ~0xFFF) !== 0 || hi !== 0) throw new CpuException(EXC_GP, 0);
			// without CR4.PCIDE only PCID 0 exists
			if (type <= 1 && (pcid & 0xFFF) !== 0) throw new CpuException(EXC_GP, 0);
			if (type === 0) this.mmu.invlpg(lin >>> 0);
			else this.mmu.flushTlb(type === 2);
			return true;
		}
		return false;
	}

	private execOpcode0F(): void {
		const op2 = this.fetch8();

		// 0F 40..4F: CMOVcc r16/32, rm16/32
		if (op2 >= 0x40 && op2 <= 0x4F) {
			const m = this.decodeModRm();
			const src = this.readRmOp(m);
			if (this.testCond(op2 & 0x0F)) {
				this.setRegOp(m.reg, src);
			}
			return;
		}

		// 0F 80..8F: Jcc rel16/rel32
		if (op2 >= 0x80 && op2 <= 0x8F) {
			const disp = this.op32 ? sign32(this.fetch32()) : sign16(this.fetch16());
			if (this.testCond(op2 & 0x0F)) {
				this.branchRel(disp);
			}
			return;
		}

		// 0F 90..9F: SETcc rm8
		if (op2 >= 0x90 && op2 <= 0x9F) {
			const m = this.decodeModRm();
			this.writeRm8(m, this.testCond(op2 & 0x0F) ? 1 : 0);
			return;
		}

		// 0F C8..CF: BSWAP r32
		if (op2 >= 0xC8 && op2 <= 0xCF) {
			const r = op2 & 7;
			const v = this.regs[r] >>> 0;
			this.regs[r] = (
				((v & 0x000000FF) << 24) |
				((v & 0x0000FF00) << 8) |
				((v >>> 8) & 0x0000FF00) |
				((v >>> 24) & 0x000000FF)
			) >>> 0;
			return;
		}

		switch (op2) {
			// Group 6: SLDT / STR / LLDT / LTR / VERR / VERW
			case 0x00: {
				if (!this.pmode || this.v86) throw new CpuException(EXC_UD);
				const m = this.decodeModRm();
				switch (m.reg) {
					case 0: // SLDT
						if (m.mod === 3 && this.op32) this.regs[m.rm] = this.ldtr.selector & 0xFFFF;
						else this.writeRm16(m, this.ldtr.selector);
						return;
					case 1: // STR
						if (m.mod === 3 && this.op32) this.regs[m.rm] = this.tr.selector & 0xFFFF;
						else this.writeRm16(m, this.tr.selector);
						return;
					case 2: { // LLDT
						this.requireCpl0();
						const sel = this.readRm16(m);
						this.ldtr = loadLdtDescriptor(this.descMem, sel, this.gdtr);
						return;
					}
					case 3: { // LTR
						this.requireCpl0();
						const sel = this.readRm16(m);
						this.tr = loadTrDescriptor(this.descMem, sel, this.gdtr);
						return;
					}
					case 4: { // VERR
						const sel = this.readRm16(m);
						this.setFlag(FLAG_ZF, this.verifySegment(sel, false));
						return;
					}
					case 5: { // VERW
						const sel = this.readRm16(m);
						this.setFlag(FLAG_ZF, this.verifySegment(sel, true));
						return;
					}
					default:
						throw new CpuException(EXC_UD);
				}
			}

			// Group 7: SGDT / SIDT / LGDT / LIDT / SMSW / LMSW / INVLPG
			case 0x01: {
				const m = this.decodeModRm();
				switch (m.reg) {
					case 0: { // SGDT m
						if (m.mod === 3) throw new CpuException(EXC_UD);
						this.writeMem16(m.segIdx, m.off, this.gdtr.limit & 0xFFFF);
						this.writeMem32(m.segIdx, (m.off + 2) >>> 0, this.gdtr.base >>> 0);
						return;
					}
					case 1: { // SIDT m or CLAC (0F 01 CA) / STAC (0F 01 CB)
						if (m.mod === 3) {
							if (m.rm === 2 || m.rm === 3) {
								if (this.v86 || (this.pmode && this.cpl !== 0)) throw new CpuException(EXC_UD);
								if (m.rm === 2) this.eflags = (this.eflags & ~(1 << 18)) >>> 0;
								else this.eflags = (this.eflags | (1 << 18)) >>> 0;
								return;
							}
							throw new CpuException(EXC_UD);
						}
						this.writeMem16(m.segIdx, m.off, this.idtr.limit & 0xFFFF);
						this.writeMem32(m.segIdx, (m.off + 2) >>> 0, this.idtr.base >>> 0);
						return;
					}
					case 2: { // LGDT m or XGETBV (0F 01 D0) / XSETBV (0F 01 D1)
						if (m.mod === 3) {
							if (m.rm === 0) {
								// XGETBV
								try {
									const res = xgetbv(this.xsaveState, this.ecx, {
										cr4Osxsave: (this.mmu.cr4 & (1 << 18)) !== 0,
									});
									this.eax = res.eax >>> 0;
									this.edx = res.edx >>> 0;
								} catch (err) {
									if (err instanceof CpuFaultError) {
										throw new CpuException(err.vector, err.errorCode);
									}
									throw err;
								}
								return;
							}
							if (m.rm === 1) {
								// XSETBV
								try {
									xsetbv(this.xsaveState, this.ecx, this.eax, this.edx, {
										cr4Osxsave: (this.mmu.cr4 & (1 << 18)) !== 0,
										cpl: this.cpl,
									});
								} catch (err) {
									if (err instanceof CpuFaultError) {
										throw new CpuException(err.vector, err.errorCode);
									}
									throw err;
								}
								return;
							}
							throw new CpuException(EXC_UD);
						}
						this.requireCpl0();
						const limit = this.readMem16(m.segIdx, m.off);
						let base = this.readMem32(m.segIdx, (m.off + 2) >>> 0);
						if (!this.op32) base &= 0x00FFFFFF;
						this.gdtr = { base: base >>> 0, limit };

						// a 32-bit lgdt replaces the whole base, so x64 must not keep old high bits
						this.x64.gdtr = { base: BigInt(base >>> 0), limit };
						return;
					}
					case 3: { // LIDT m
						this.requireCpl0();
						if (m.mod === 3) throw new CpuException(EXC_UD);
						const limit = this.readMem16(m.segIdx, m.off);
						let base = this.readMem32(m.segIdx, (m.off + 2) >>> 0);
						if (!this.op32) base &= 0x00FFFFFF;
						this.idtr = { base: base >>> 0, limit };
						this.x64.idtr = { base: BigInt(base >>> 0), limit };
						return;
					}
					case 4: { // SMSW rm16/32
						const msw = this.mmu.cr0 & 0xFFFF;
						if (m.mod === 3 && this.op32) this.regs[m.rm] = msw;
						else this.writeRm16(m, msw);
						return;
					}
					case 6: { // LMSW rm16
						this.requireCpl0();
						const val = this.readRm16(m);
						// LMSW updates bits 0..3 and cannot clear CR0.PE once set.
						const peKeep = this.mmu.cr0 & CR0_PE;
						this.mmu.setCr0((this.mmu.cr0 & ~0x000F) | (val & 0x000F) | peKeep);
						this.syncLongModeState();
						return;
					}
					case 7: { // INVLPG m or SWAPGS (0F 01 F8) / RDTSCP (0F 01 F9)
						if (m.mod === 3) {
							if (m.rm === 0) {
								// SWAPGS
								this.requireCpl0();
								this.msrBank.swapGs();
								return;
							}
							if (m.rm === 1) {
								this.eax = this.cycles >>> 0;
								this.edx = Math.floor(this.cycles / 0x100000000) >>> 0;
								this.ecx = Number(this.msrBank.tscAux & 0xFFFFFFFFn) >>> 0;
								return;
							}
							throw new CpuException(EXC_UD);
						}
						this.requireCpl0();
						this.mmu.invlpg(this.linearAddr(m.segIdx, m.off));
						return;
					}
					default:
						throw new CpuException(EXC_UD);
				}
			}

			// LAR r, rm
			case 0x02: {
				if (!this.pmode || this.v86) throw new CpuException(EXC_UD);
				const m = this.decodeModRm();
				const sel = this.readRm16(m);
				try {
					const desc = loadSegmentDescriptor(this.descMem, sel, this.gdtr, this.ldtr);
					const rpl = sel & 3;
					const sysValid = !isSystemSegment(desc) || ((1 << desc.type) & 0xDAFE) !== 0;
					const ok =
						(sel & 0xFFFC) !== 0 &&
						sysValid &&
						(isConformingCode(desc) || (this.cpl <= desc.dpl && rpl <= desc.dpl));
					if (ok) {
						// Preserve descriptor bits 8..15 (access), 16..19 (limit_hi), and 20..23 (AVL, L, D/B, G).
						// Win16 KRNL286/KRNL386 stores GMEM_DISCARDABLE in AVL (bit 20) and writes LAR back into LDT[sel]+5..6.
						const limitHi = ((desc.granularity ? (desc.limit >>> 28) : (desc.limit >>> 16)) & 0x0f) << 16;
						const ar = (
							(desc.access << 8) |
							limitHi |
							(desc.avl ? 0x00100000 : 0) |
							(desc.isLong ? 0x00200000 : 0) |
							(desc.is32 ? 0x00400000 : 0) |
							(desc.granularity << 23)
						) >>> 0;
						this.setRegOp(m.reg, ar);
						this.setFlag(FLAG_ZF, true);
					} else {
						this.setFlag(FLAG_ZF, false);
					}
				} catch {
					this.setFlag(FLAG_ZF, false);
				}
				return;
			}

			// LSL r, rm
			case 0x03: {
				if (!this.pmode || this.v86) throw new CpuException(EXC_UD);
				const m = this.decodeModRm();
				const sel = this.readRm16(m);
				try {
					const desc = loadSegmentDescriptor(this.descMem, sel, this.gdtr, this.ldtr);
					const rpl = sel & 3;
					const ok =
						(sel & 0xFFFC) !== 0 &&
						(isConformingCode(desc) || (this.cpl <= desc.dpl && rpl <= desc.dpl));
					if (ok) {
						this.setRegOp(m.reg, desc.limit);
						this.setFlag(FLAG_ZF, true);
					} else {
						this.setFlag(FLAG_ZF, false);
					}
				} catch {
					this.setFlag(FLAG_ZF, false);
				}
				return;
			}

			// SYSCALL: cpu16 only sees it in compatibility mode, legacy modes raise #UD
			case 0x05:
				if (!this.isCompatibilityMode()) throw new CpuException(EXC_UD);
				this.compatSyscall();
				return;

			// CLTS
			case 0x06:
				this.requireCpl0();
				this.mmu.setCr0(this.mmu.cr0 & ~CR0_TS);
				return;

			// INVD / WBINVD
			case 0x08:
			case 0x09:
				this.requireCpl0();
				return;

			// MOV r32, CRn (0F 20)
			case 0x20: {
				this.requireCpl0();
				const byte = this.fetch8();
				const cr = (byte >> 3) & 7;
				const rm = byte & 7;
				if (cr === 0) this.regs[rm] = this.mmu.cr0;
				else if (cr === 2) this.regs[rm] = this.mmu.cr2;
				else if (cr === 3) this.regs[rm] = this.mmu.cr3;
				else if (cr === 4) this.regs[rm] = this.mmu.cr4;
				else throw new CpuException(EXC_UD);
				return;
			}

			// MOV r32, DRn (0F 21)
			case 0x21: {
				this.requireCpl0();
				const byte = this.fetch8();
				const drIdx = (byte >> 3) & 7;
				const rm = byte & 7;
				this.regs[rm] = this.dr[drIdx];
				return;
			}

			// MOV CRn, r32 (0F 22)
			case 0x22: {
				this.requireCpl0();
				const byte = this.fetch8();
				const cr = (byte >> 3) & 7;
				const rm = byte & 7;
				const val = this.regs[rm] >>> 0;
				if (cr === 0) {
					this.mmu.setCr0(val | CR0_ET);
					this.syncLongModeState();
				} else if (cr === 2) {
					this.mmu.cr2 = val;
				} else if (cr === 3) {
					this.mmu.setCr3(val);
				} else if (cr === 4) {
					this.mmu.setCr4(val);
					this.syncLongModeState();
				} else {
					throw new CpuException(EXC_UD);
				}
				return;
			}

			// MOV DRn, r32 (0F 23)
			case 0x23: {
				this.requireCpl0();
				const byte = this.fetch8();
				const drIdx = (byte >> 3) & 7;
				const rm = byte & 7;
				this.dr[drIdx] = this.regs[rm] >>> 0;
				return;
			}

			// WRMSR (0F 30)
			case 0x30: {
				this.requireCpl0();
				this.writeMsrU64(this.ecx >>> 0, joinU64(this.eax, this.edx));
				return;
			}

			// RDTSC (0F 31)
			case 0x31:
				this.eax = this.cycles >>> 0;
				this.edx = Math.floor(this.cycles / 0x100000000) >>> 0;
				return;

			// RDMSR (0F 32)
			case 0x32: {
				this.requireCpl0();
				const { lo, hi } = splitU64(this.readMsrU64(this.ecx >>> 0));
				this.eax = lo;
				this.edx = hi;
				return;
			}

			// SYSENTER (0F 34)
			case 0x34: {
				if (!this.pmode) throw new CpuException(EXC_GP, 0);
				const csMsr = (this.msrs.get(0x174)?.lo ?? 0) & 0xFFFC;
				if (csMsr === 0) throw new CpuException(EXC_GP, 0);
				const espMsr = (this.msrs.get(0x175)?.lo ?? 0) >>> 0;
				const eipMsr = (this.msrs.get(0x176)?.lo ?? 0) >>> 0;
				this.eflags = (this.eflags & ~(FLAG_VM | FLAG_IF | FLAG_RF)) >>> 0;
				this.cpl = 0;
				this.setSegmentCache(SREG_CS, {
					selector: csMsr & 0xFFFF,
					base: 0,
					limit: 0xFFFFFFFF,
					access: 0x9B,
					granularity: 0xCF,
					is32: true,
					present: true,
					dpl: 0,
					type: 0x1B,
				});
				const ssSel = (csMsr + 8) & 0xFFFF;
				this.setSegmentCache(SREG_SS, {
					selector: ssSel,
					base: 0,
					limit: 0xFFFFFFFF,
					access: 0x93,
					granularity: 0xCF,
					is32: true,
					present: true,
					dpl: 0,
					type: 0x13,
				});
				this.fetchPtr = -1;
				this.fetchEndPtr = -1;
				this.esp = espMsr;
				this.eip = eipMsr;
				return;
			}

			// SYSEXIT (0F 35)
			case 0x35: {
				if (!this.pmode || this.v86 || this.cpl !== 0) throw new CpuException(EXC_GP, 0);
				const csMsr = (this.msrs.get(0x174)?.lo ?? 0) & 0xFFFC;
				if (csMsr === 0) throw new CpuException(EXC_GP, 0);
				this.cpl = 3;
				const csSel = ((csMsr + 16) | 3) & 0xFFFF;
				this.setSegmentCache(SREG_CS, {
					selector: csSel,
					base: 0,
					limit: 0xFFFFFFFF,
					access: 0xFB,
					granularity: 0xCF,
					is32: true,
					present: true,
					dpl: 3,
					type: 0x1B,
				});
				const ssSel = ((csMsr + 24) | 3) & 0xFFFF;
				this.setSegmentCache(SREG_SS, {
					selector: ssSel,
					base: 0,
					limit: 0xFFFFFFFF,
					access: 0xF3,
					granularity: 0xCF,
					is32: true,
					present: true,
					dpl: 3,
					type: 0x13,
				});
				this.fetchPtr = -1;
				this.fetchEndPtr = -1;
				this.eip = this.edx >>> 0;
				this.esp = this.ecx >>> 0;
				return;
			}

			// PUSH/POP FS, GS
			case 0xA0: this.pushOp(this.sregs[SREG_FS]); return;
			case 0xA1: this.loadSegReg(SREG_FS, this.popOp() & 0xFFFF); return;
			case 0xA8: this.pushOp(this.sregs[SREG_GS]); return;
			case 0xA9: this.loadSegReg(SREG_GS, this.popOp() & 0xFFFF); return;

			// CPUID (0F A2) - delegates to CpuIdController with x86-64 Long Mode features
			case 0xA2: {
				const res = this.queryCpuid(this.eax >>> 0, this.ecx >>> 0);
				this.eax = res.eax;
				this.ebx = res.ebx;
				this.ecx = res.ecx;
				this.edx = res.edx;
				return;
			}

			// FXSAVE / FXRSTOR / LDMXCSR / STMXCSR / XSAVE / XRSTOR / XSAVEOPT / fences (0F AE)
			case 0xAE: {
				const m = this.decodeModRm();
				if (m.mod === 3) {
					// LFENCE (5), MFENCE (6), SFENCE (7)
					if (m.reg >= 5 && m.reg <= 7) return;
					throw new CpuException(EXC_UD);
				}
				if (this.has66Prefix && this.repPrefix === 0 && (m.reg === 6 || m.reg === 7)) {
					// CLWB (66 0F AE /6) / CLFLUSHOPT (66 0F AE /7)
					this.readMem8(m.segIdx, m.off);
					return;
				}
				if (m.reg === 2) {
					// LDMXCSR m32
					const val = this.readMem32(m.segIdx, m.off) >>> 0;
					// bits outside MXCSR_MASK (the value FXSAVE reports) raise #GP(0)
					if ((val & ~this.simd.mxcsrMask) !== 0) throw new CpuException(EXC_GP, 0);
					this.simd.mxcsr = val;
					this.xsaveState.mxcsr = val;
					return;
				}
				if (m.reg === 3) {
					// STMXCSR m32
					this.writeMem32(m.segIdx, m.off, this.simd.mxcsr >>> 0);
					return;
				}
				if (m.reg === 0 || m.reg === 1 || m.reg === 4 || m.reg === 5 || m.reg === 6) {
					const xmem = this.createXsaveMemory(m.segIdx);
					const addr = BigInt(m.off >>> 0);
					const opts = {
						cr4Osxsave: (this.mmu.cr4 & (1 << 18)) !== 0,
						cr0Ts: (this.mmu.cr0 & CR0_TS) !== 0,
						cpl: this.cpl,
						ia32Xss: this.msrBank.xss,
					};
					try {
						if (m.reg === 0) {
							// FXSAVE m512byte: requires 16-byte alignment (NOT XSAVE's 64-byte alignment) and does not touch bytes 512..575.
							if (opts.cr0Ts) throw new CpuException(7);
							if ((m.off & 0x0F) !== 0) throw new CpuException(EXC_GP, 0);
							this.x87.exportFxsave(this.simd);
							this.simd.fxsave(
								(a, v) => this.writeMem8(m.segIdx, a >>> 0, v),
								(a, v) => this.writeMem16(m.segIdx, a >>> 0, v),
								(a, v) => this.writeMem32(m.segIdx, a >>> 0, v),
								m.off >>> 0,
								false,
							);
						} else if (m.reg === 1) {
							// FXRSTOR m512byte: requires 16-byte alignment and restores XMM0..XMM7 + x87 + MXCSR directly into SimdUnit.
							if (opts.cr0Ts) throw new CpuException(7);
							if ((m.off & 0x0F) !== 0) throw new CpuException(EXC_GP, 0);
							if ((this.readMem32(m.segIdx, (m.off + 24) >>> 0) & ~this.simd.mxcsrMask) !== 0) throw new CpuException(EXC_GP, 0);
							this.simd.fxrstor(
								(a) => this.readMem8(m.segIdx, a >>> 0),
								(a) => this.readMem16(m.segIdx, a >>> 0),
								(a) => this.readMem32(m.segIdx, a >>> 0),
								m.off >>> 0,
								false,
							);
							this.x87.importFxrstor(this.simd);
							this.fpuControlWord = this.x87.cw & 0xFFFF;
							this.fpuStatusWord = this.x87.getStatusWord() & 0xFFFF;
							this.fpuTagWord = this.x87.tw & 0xFFFF;
							this.xsaveState.mxcsr = this.simd.mxcsr >>> 0;
						} else if (m.reg === 4) {
							this.syncUnitsToXsaveState();
							xsave(this.xsaveState, xmem, addr, this.eax, this.edx, opts);
						} else if (m.reg === 5) {
							this.syncUnitsToXsaveState();
							xrstor(this.xsaveState, xmem, addr, this.eax, this.edx, opts);
							this.syncXsaveStateToUnits();
						} else {
							this.syncUnitsToXsaveState();
							xsaveopt(this.xsaveState, xmem, addr, this.eax, this.edx, opts);
						}
					} catch (err) {
						if (err instanceof CpuFaultError) {
							throw new CpuException(err.vector, err.errorCode);
						}
						throw err;
					}
					return;
				}
				if (m.reg === 7) {
					// CLFLUSH m
					return;
				}
				throw new CpuException(EXC_UD);
			}

			// BT / BTS / BTR / BTC rm, r
			case 0xA3: this.execBitTest(0, false); return;
			case 0xAB: this.execBitTest(1, false); return;
			case 0xB3: this.execBitTest(2, false); return;
			case 0xBB: this.execBitTest(3, false); return;

			// Group 8: BT / BTS / BTR / BTC rm, imm8
			case 0xBA: this.execBitTest(-1, true); return;

			// SHLD / SHRD
			case 0xA4: this.execDoubleShift(false, true); return;
			case 0xA5: this.execDoubleShift(false, false); return;
			case 0xAC: this.execDoubleShift(true, true); return;
			case 0xAD: this.execDoubleShift(true, false); return;

			// IMUL r, rm (0F AF)
			case 0xAF: {
				const m = this.decodeModRm();
				if (this.op32) {
					const a = BigInt(sign32(this.regs[m.reg]));
					const b = BigInt(sign32(this.readRm32(m)));
					const res = a * b;
					const r32 = Number(res & 0xFFFFFFFFn) >>> 0;
					this.regs[m.reg] = r32;
					const ov = BigInt(sign32(r32)) !== res;
					this.setFlag(FLAG_CF, ov);
					this.setFlag(FLAG_OF, ov);
				} else {
					const a = sign16(this.getReg16(m.reg));
					const b = sign16(this.readRm16(m));
					const res = a * b;
					const r16 = res & 0xFFFF;
					this.setReg16(m.reg, r16);
					const ov = sign16(r16) !== res;
					this.setFlag(FLAG_CF, ov);
					this.setFlag(FLAG_OF, ov);
				}
				return;
			}

			// CMPXCHG rm8, r8 / rm16/32, r16/32
			case 0xB0: {
				const m = this.decodeModRm();
				const dst = this.readRm8(m);
				this.sub8(this.al, dst, 0);
				if (this.al === dst) {
					this.writeRm8(m, this.getReg8(m.reg));
				} else {
					this.al = dst;
				}
				return;
			}
			case 0xB1: {
				const m = this.decodeModRm();
				const dst = this.readRmOp(m);
				const acc = this.op32 ? this.eax : this.ax;
				if (this.op32) this.sub32(acc, dst, 0);
				else this.sub16(acc, dst, 0);
				if (acc === dst) {
					this.writeRmOp(m, this.getRegOp(m.reg));
				} else {
					if (this.op32) this.eax = dst;
					else this.ax = dst;
				}
				return;
			}

			// LSS / LFS / LGS
			case 0xB2: {
				const m = this.decodeModRm();
				if (m.mod === 3) throw new CpuException(EXC_UD);
				const off = this.op32 ? this.readMem32(m.segIdx, m.off) : this.readMem16(m.segIdx, m.off);
				const sel = this.readMem16(m.segIdx, (m.off + (this.op32 ? 4 : 2)) >>> 0);
				this.loadSegReg(SREG_SS, sel);
				this.setRegOp(m.reg, off);
				this.irqInhibit = true;
				return;
			}
			case 0xB4: {
				const m = this.decodeModRm();
				if (m.mod === 3) throw new CpuException(EXC_UD);
				const off = this.op32 ? this.readMem32(m.segIdx, m.off) : this.readMem16(m.segIdx, m.off);
				const sel = this.readMem16(m.segIdx, (m.off + (this.op32 ? 4 : 2)) >>> 0);
				this.loadSegReg(SREG_FS, sel);
				this.setRegOp(m.reg, off);
				return;
			}
			case 0xB5: {
				const m = this.decodeModRm();
				if (m.mod === 3) throw new CpuException(EXC_UD);
				const off = this.op32 ? this.readMem32(m.segIdx, m.off) : this.readMem16(m.segIdx, m.off);
				const sel = this.readMem16(m.segIdx, (m.off + (this.op32 ? 4 : 2)) >>> 0);
				this.loadSegReg(SREG_GS, sel);
				this.setRegOp(m.reg, off);
				return;
			}

			// MOVZX r16/32, rm8 (0F B6) and MOVZX r32, rm16 (0F B7)
			case 0xB6: {
				const m = this.decodeModRm();
				const v = this.readRm8(m) & 0xFF;
				this.setRegOp(m.reg, v);
				return;
			}
			case 0xB7: {
				const m = this.decodeModRm();
				const v = this.readRm16(m) & 0xFFFF;
				this.setRegOp(m.reg, v);
				return;
			}

			// POPCNT (F3 0F B8)
			case 0xB8: {
				if (this.repPrefix !== 0xF3) throw new CpuException(EXC_UD);
				const m = this.decodeModRm();
				let v = this.readRmOp(m) >>> 0;
				let cnt = 0;
				while (v !== 0) {
					v = (v & (v - 1)) >>> 0;
					cnt++;
				}
				this.setRegOp(m.reg, cnt);
				this.setFlag(FLAG_ZF, cnt === 0);
				this.setFlag(FLAG_CF, false);
				this.setFlag(FLAG_OF, false);
				this.setFlag(FLAG_SF, false);
				this.setFlag(FLAG_PF, false);
				this.setFlag(FLAG_AF, false);
				return;
			}

			// BSF (0F BC) / BSR (0F BD) / LZCNT (F3 0F BD)
			case 0xBC: {
				const m = this.decodeModRm();
				const v = this.readRmOp(m);
				if (this.repPrefix === 0xF3) {
					// TZCNT (BMI1): the operand width for a zero source, CF = source zero, ZF = result zero
					let idx = 0;
					if (v === 0) idx = this.op32 ? 32 : 16;
					else while (((v >>> idx) & 1) === 0) idx++;
					this.setRegOp(m.reg, idx);
					this.setFlag(FLAG_CF, v === 0);
					this.setFlag(FLAG_ZF, idx === 0);
					return;
				}
				if (v === 0) {
					this.setFlag(FLAG_ZF, true);
				} else {
					this.setFlag(FLAG_ZF, false);
					let idx = 0;
					while (((v >>> idx) & 1) === 0) idx++;
					this.setRegOp(m.reg, idx);
				}
				return;
			}
			case 0xBD: {
				const m = this.decodeModRm();
				const v = this.readRmOp(m) >>> 0;
				const bits = this.op32 ? 32 : 16;
				if (this.repPrefix === 0xF3) {
					// LZCNT
					if (v === 0) {
						this.setRegOp(m.reg, bits);
						this.setFlag(FLAG_CF, true);
						this.setFlag(FLAG_ZF, false);
					} else {
						let idx = bits - 1;
						while (idx > 0 && ((v >>> idx) & 1) === 0) idx--;
						const lead = bits - 1 - idx;
						this.setRegOp(m.reg, lead);
						this.setFlag(FLAG_CF, false);
						this.setFlag(FLAG_ZF, lead === 0);
					}
					return;
				}
				if (v === 0) {
					this.setFlag(FLAG_ZF, true);
				} else {
					this.setFlag(FLAG_ZF, false);
					let idx = bits - 1;
					while (idx > 0 && ((v >>> idx) & 1) === 0) idx--;
					this.setRegOp(m.reg, idx);
				}
				return;
			}

			// MOVSX r16/32, rm8 (0F BE) and MOVSX r32, rm16 (0F BF)
			case 0xBE: {
				const m = this.decodeModRm();
				const s = sign8(this.readRm8(m));
				this.setRegOp(m.reg, this.op32 ? (s >>> 0) : (s & 0xFFFF));
				return;
			}
			case 0xBF: {
				const m = this.decodeModRm();
				const s = sign16(this.readRm16(m));
				this.setRegOp(m.reg, this.op32 ? (s >>> 0) : (s & 0xFFFF));
				return;
			}

			// XADD rm8, r8 / rm16/32, r16/32
			case 0xC0: {
				const m = this.decodeModRm();
				const dst = this.readRm8(m);
				const src = this.getReg8(m.reg);
				const sum = this.add8(dst, src, 0);
				this.writeRm8(m, sum);
				this.setReg8(m.reg, dst);
				return;
			}
			case 0xC1: {
				const m = this.decodeModRm();
				const dst = this.readRmOp(m);
				const src = this.getRegOp(m.reg);
				const sum = this.op32 ? this.add32(dst, src, 0) : this.add16(dst, src, 0);
				this.writeRmOp(m, sum);
				this.setRegOp(m.reg, dst);
				return;
			}

			// CMPXCHG8B (0F C7 /1), XRSTORS (/3), XSAVEC (/4), XSAVES (/5)
			case 0xC7: {
				const m = this.decodeModRm();
				if (m.mod === 3 && m.reg === 7 && this.repPrefix === 0xF3) {
					// RDPID
					this.regs[m.rm] = Number(this.msrBank.tscAux & 0xFFFFFFFFn) >>> 0;
					return;
				}
				if (m.mod === 3 && (m.reg === 6 || m.reg === 7) && this.repPrefix === 0) {
					// RDRAND / RDSEED: always deliver, CF=1 and OF SF ZF AF PF clear
					this.setRegOp(m.rm, (Math.random() * 0x100000000) >>> 0);
					this.eflags = ((this.eflags & ~0x8D5) | FLAG_CF) >>> 0;
					return;
				}
				if (m.mod === 3) throw new CpuException(EXC_UD);
				if (m.reg === 3 || m.reg === 4 || m.reg === 5) {
					const xmem = this.createXsaveMemory(m.segIdx);
					const addr = BigInt(m.off >>> 0);
					const opts = {
						cr4Osxsave: (this.mmu.cr4 & (1 << 18)) !== 0,
						cr0Ts: (this.mmu.cr0 & CR0_TS) !== 0,
						cpl: this.cpl,
						ia32Xss: this.msrBank.xss,
					};
					try {
						if (m.reg === 3) {
							this.syncUnitsToXsaveState();
							xrstors(this.xsaveState, xmem, addr, this.eax, this.edx, opts);
							this.syncXsaveStateToUnits();
						} else if (m.reg === 4) {
							this.syncUnitsToXsaveState();
							xsavec(this.xsaveState, xmem, addr, this.eax, this.edx, opts);
						} else {
							this.syncUnitsToXsaveState();
							xsaves(this.xsaveState, xmem, addr, this.eax, this.edx, opts);
						}
					} catch (err) {
						if (err instanceof CpuFaultError) {
							throw new CpuException(err.vector, err.errorCode);
						}
						throw err;
					}
					return;
				}
				if (m.reg !== 1) throw new CpuException(EXC_UD);
				const lo = this.readMem32(m.segIdx, m.off);
				const hi = this.readMem32(m.segIdx, (m.off + 4) >>> 0);
				if (lo === (this.eax >>> 0) && hi === (this.edx >>> 0)) {
					this.setFlag(FLAG_ZF, true);
					this.writeMem32(m.segIdx, m.off, this.ebx >>> 0);
					this.writeMem32(m.segIdx, (m.off + 4) >>> 0, this.ecx >>> 0);
				} else {
					this.setFlag(FLAG_ZF, false);
					this.eax = lo >>> 0;
					this.edx = hi >>> 0;
				}
				return;
			}

			// BSWAP r32 (0F C8..0F CF)
			case 0xC8: case 0xC9: case 0xCA: case 0xCB:
			case 0xCC: case 0xCD: case 0xCE: case 0xCF: {
				const r = op2 & 7;
				const v = this.regs[r] >>> 0;
				this.regs[r] = (
					((v & 0xFF) << 24) |
					((v & 0xFF00) << 8) |
					((v >>> 8) & 0xFF00) |
					((v >>> 24) & 0xFF)
				) >>> 0;
				return;
			}

			// SSSE3, SSE4.1, SSE4.2, AES-NI, SHA, CRC32, MOVBE, ADX, INVPCID (0F 38) and
			// SSSE3, SSE4.1, SSE4.2, PCLMULQDQ, AES-NI, SHA (0F 3A)
			case 0x38: {
				this.syncEipFromFetch();
				const op3 = this.fetch8();
				if (this.exec38Gpr(op3)) return;
				legacyExecute(this.vexHost ??= this.makeVexHost(), 2, op3, this.legacySimdPrefix(), 0);
				return;
			}
			case 0x3A:
				this.syncEipFromFetch();
				legacyExecute(this.vexHost ??= this.makeVexHost(), 3, this.fetch8(), this.legacySimdPrefix(), 0);
				return;

			// PREFETCH / PREFETCHW and the reserved 0F 0D hints: NOPs on a memory operand
			case 0x0D: {
				const m = this.decodeModRm();
				if (m.mod === 3) throw new CpuException(EXC_UD);
				return;
			}

			// RDPMC: CPL 0, or any CPL with CR4.PCE; the counters read as zero
			case 0x33: {
				if (this.pmode && this.cpl !== 0 && (this.mmu.cr4 & (1 << 8)) === 0) throw new CpuException(EXC_GP, 0);
				if ((this.ecx >>> 0) > 5) throw new CpuException(EXC_GP, 0);
				this.eax = 0;
				this.edx = 0;
				return;
			}

			default: {
				this.syncEipFromFetch();
				const simdPrefix: 0 | 0x66 | 0xF2 | 0xF3 =
					this.repPrefix === 0xF2 ? 0xF2 :
					this.repPrefix === 0xF3 ? 0xF3 :
					this.has66Prefix ? 0x66 : 0;
				// SSE, SSE2, SSE3 and MMX forms run on the shared executor, which keeps exact MXCSR
				// flags, #XM, 16-byte alignment and the MMX registers; EMMS and anything it does not
				// claim stay on the paths below
				if (legacyClaims(1, op2, this.legacySimdPrefix())) {
					legacyExecute(this.vexHost ??= this.makeVexHost(), 1, op2, this.legacySimdPrefix(), 0);
					return;
				}
				if (simdPrefix === 0 && this.execMmx0F(op2)) {
					return;
				}
				// SSE3 (MOVSLDUP, MOVSHDUP, MOVDDUP, HADDPS/PD, HSUBPS/PD, ADDSUBPS/PD, LDDQU) and the
				// MMX/SSE conversions (CVTPI2PS/PD, CVT(T)PS2PI, CVT(T)PD2PI)
				const sse3 =
					(op2 === 0x12 && (simdPrefix === 0xF2 || simdPrefix === 0xF3)) ||
					(op2 === 0x16 && simdPrefix === 0xF3) ||
					((op2 === 0x7C || op2 === 0x7D || op2 === 0xD0) && (simdPrefix === 0x66 || simdPrefix === 0xF2)) ||
					(op2 === 0xF0 && simdPrefix === 0xF2) ||
					((op2 === 0x2A || op2 === 0x2C || op2 === 0x2D) && (simdPrefix === 0 || simdPrefix === 0x66));
				if (sse3) {
					legacyExecute(this.vexHost ??= this.makeVexHost(), 1, op2, this.legacySimdPrefix(), 0);
					return;
				}
				if (execSse2Opcode0F(this.sse2Host, op2, simdPrefix)) {
					return;
				}
				throw new CpuException(EXC_UD);
			}
		}
	}

	private execMmx0F(op2: number): boolean {
		const isMmx =
			(op2 >= 0x60 && op2 <= 0x6B) ||
			op2 === 0x6E || op2 === 0x6F ||
			(op2 >= 0x70 && op2 <= 0x77) ||
			op2 === 0x7E || op2 === 0x7F ||
			op2 === 0xC4 || op2 === 0xC5 ||
			(op2 >= 0xD1 && op2 <= 0xD5) ||
			op2 === 0xD7 ||
			(op2 >= 0xD8 && op2 <= 0xE5) ||
			op2 === 0xE7 ||
			(op2 >= 0xE8 && op2 <= 0xEF) ||
			(op2 >= 0xF1 && op2 <= 0xF6) ||
			(op2 >= 0xF8 && op2 <= 0xFE);
		if (!isMmx) return false;
		if ((this.mmu.cr0 & (0x04 | CR0_TS)) !== 0) {
			throw new CpuException(7);
		}
		if (op2 === 0x77) {
			this.x87.execMmx(0x77);
			return true;
		}
		const m = this.decodeModRm();
		const modrm = (m.mod << 6) | (m.reg << 3) | m.rm;
		const hasImm8 =
			op2 === 0x70 || op2 === 0x71 || op2 === 0x72 || op2 === 0x73 ||
			op2 === 0xC4 || op2 === 0xC5;
		const imm8 = hasImm8 ? this.fetch8() : undefined;
		const mem: X87MemAccess | undefined = m.mod !== 3 ? {
			readBytes: (offset: number, length: number): Uint8Array => {
				const out = new Uint8Array(length);
				for (let i = 0; i < length; i++) {
					out[i] = this.readMem8(m.segIdx, (m.off + offset + i) >>> 0);
				}
				return out;
			},
			writeBytes: (offset: number, data: Uint8Array): void => {
				for (let i = 0; i < data.length; i++) {
					this.writeMem8(m.segIdx, (m.off + offset + i) >>> 0, data[i]);
				}
			},
		} : undefined;
		const gpr32 = (op2 === 0x6E || op2 === 0xC4) && m.mod === 3
			? (this.regs[m.rm] >>> 0)
			: undefined;
		const setGpr32 = op2 === 0x7E && m.mod === 3
			? (v: number) => { this.regs[m.rm] = v >>> 0; }
			: (op2 === 0xC5 || op2 === 0xD7)
				? (v: number) => { this.regs[m.reg] = v >>> 0; }
				: undefined;
		this.x87.execMmx(op2, modrm, { mem, imm8, gpr32, setGpr32 });
		return true;
	}

	private verifySegment(sel: number, forWrite: boolean): boolean {
		if ((sel & 0xFFFC) === 0) return false;
		try {
			const desc = loadSegmentDescriptor(this.descMem, sel, this.gdtr, this.ldtr);
			if (isSystemSegment(desc)) return false;
			if (forWrite && !isWritableSegment(desc)) return false;
			if (!forWrite && !isReadableSegment(desc)) return false;
			const rpl = sel & 3;
			if (!isConformingCode(desc) && (this.cpl > desc.dpl || rpl > desc.dpl)) return false;
			return true;
		} catch {
			return false;
		}
	}

	// mode: 0 = BT, 1 = BTS, 2 = BTR, 3 = BTC, -1 = read from m.reg (4..7)
	private execBitTest(mode: number, isImm: boolean): void {
		const m = this.decodeModRm();
		const opMode = mode >= 0 ? mode : (m.reg - 4);
		if (opMode < 0 || opMode > 3) throw new CpuException(EXC_UD);

		const width = this.op32 ? 32 : 16;
		let bitIndex: number;
		let targetOff = m.off;

		if (isImm) {
			bitIndex = this.fetch8() & (width - 1);
		} else {
			const raw = this.op32 ? sign32(this.regs[m.reg]) : sign16(this.getReg16(m.reg));
			if (m.mod === 3) {
				bitIndex = raw & (width - 1);
			} else {
				const byteStride = width >> 3;
				const wordOffset = Math.floor(raw / width);
				targetOff = (m.off + wordOffset * byteStride) >>> 0;
				bitIndex = raw - wordOffset * width;
			}
		}

		const mask = (1 << bitIndex) >>> 0;
		const val = m.mod === 3
			? this.getRegOp(m.rm)
			: (this.op32 ? this.readMem32(m.segIdx, targetOff) : this.readMem16(m.segIdx, targetOff));

		this.setFlag(FLAG_CF, (val & mask) !== 0);

		if (opMode === 0) return;

		let nextVal = val;
		if (opMode === 1) nextVal = (val | mask) >>> 0;
		else if (opMode === 2) nextVal = (val & ~mask) >>> 0;
		else if (opMode === 3) nextVal = (val ^ mask) >>> 0;

		if (m.mod === 3) {
			this.setRegOp(m.rm, nextVal);
		} else if (this.op32) {
			this.writeMem32(m.segIdx, targetOff, nextVal);
		} else {
			this.writeMem16(m.segIdx, targetOff, nextVal & 0xFFFF);
		}
	}

	private execDoubleShift(isRight: boolean, isImm: boolean): void {
		const m = this.decodeModRm();
		const rawCount = isImm ? this.fetch8() : this.cl;
		const count = rawCount & 0x1F;
		if (count === 0) return;

		if (this.op32) {
			const dst = this.readRm32(m);
			const src = this.regs[m.reg] >>> 0;
			let res: number;
			let cf: number;
			if (!isRight) {
				cf = (dst >>> (32 - count)) & 1;
				res = ((dst << count) | (src >>> (32 - count))) >>> 0;
				this.setFlag(FLAG_OF, count === 1 && (((res >>> 31) ^ (dst >>> 31)) & 1) !== 0);
			} else {
				cf = (dst >>> (count - 1)) & 1;
				res = ((dst >>> count) | (src << (32 - count))) >>> 0;
				this.setFlag(FLAG_OF, count === 1 && (((res >>> 31) ^ (dst >>> 31)) & 1) !== 0);
			}
			this.writeRm32(m, res);
			this.setSzp32(res);
			this.setFlag(FLAG_CF, cf !== 0);
		} else {
			const c = count & 0x1F;
			if (c === 0) return;
			const dst = this.readRm16(m);
			const src = this.getReg16(m.reg);
			let res: number;
			let cf: number;
			if (!isRight) {
				if (c <= 16) {
					cf = (dst >>> (16 - c)) & 1;
					res = ((dst << c) | (src >>> (16 - c))) & 0xFFFF;
				} else {
					cf = (src >>> (32 - c)) & 1;
					res = (src << (c - 16)) & 0xFFFF;
				}
				this.setFlag(FLAG_OF, c === 1 && (((res >>> 15) ^ (dst >>> 15)) & 1) !== 0);
			} else {
				if (c <= 16) {
					cf = (dst >>> (c - 1)) & 1;
					res = ((dst >>> c) | (src << (16 - c))) & 0xFFFF;
				} else {
					// counts 17..31 are undefined for 16 bits; the reference CPU shifts the
					// zero-extended destination with the 32-bit formula, leaving src << (32 - c)
					cf = 0;
					res = (src << (32 - c)) & 0xFFFF;
				}
				this.setFlag(FLAG_OF, c === 1 && (((res >>> 15) ^ (dst >>> 15)) & 1) !== 0);
			}
			this.writeRm16(m, res);
			this.setSzp16(res);
			this.setFlag(FLAG_CF, cf !== 0);
		}
	}

	private execStringOp(op: number): void {
		const isRep = this.repPrefix !== 0;
		const isCompare = op === 0xA6 || op === 0xA7 || op === 0xAE || op === 0xAF;
		const isWordOp = op === 0xA5 || op === 0xA7 || op === 0xAB || op === 0xAD || op === 0xAF || op === 0x6D || op === 0x6F;
		const op32 = this.op32;
		const addr32 = this.addr32;
		const stepSize = isWordOp ? (op32 ? 4 : 2) : 1;
		const delta = this.getFlag(FLAG_DF) ? -stepSize : stepSize;
		const srcSegIdx = this.dataSegIdx(SREG_DS);
		const dstSegIdx = SREG_ES;

		// the I/O permission check comes first: a REP INS or OUTS with a zero count still faults
		if (op >= 0x6C && op <= 0x6F) {
			const width = (op === 0x6C || op === 0x6E) ? 1 : (op32 ? 4 : 2);
			this.checkIoPermission(this.dx, width);
		}

		let cnt = isRep ? (addr32 ? (this.regs[REG_ECX] >>> 0) : (this.regs[REG_ECX] & 0xFFFF)) : 1;
		if (isRep && cnt === 0) return;

		let si = addr32 ? (this.regs[REG_ESI] >>> 0) : (this.regs[REG_ESI] & 0xFFFF);
		let di = addr32 ? (this.regs[REG_EDI] >>> 0) : (this.regs[REG_EDI] & 0xFFFF);

		// Page-clamped bulk fast path for DF=0 REP MOVS* and REP STOS* into direct RAM.
		if (
			isRep &&
			cnt > 1 &&
			delta > 0 &&
			(op === 0xA4 || op === 0xA5 || op === 0xAA || op === 0xAB) &&
			this.memory.a20Enabled &&
			!this.memory.hasLowMmio
		) {
			const isMovs = op === 0xA4 || op === 0xA5;
			const pm = (this.mmu.cr0 & CR0_PE) !== 0;
			const v86 = pm && (this.eflags & FLAG_VM) !== 0;
			let segOk = true;
			let srcBase = 0;
			let dstBase = 0;
			let srcLimit = 0xFFFFFFFF;
			let dstLimit = 0xFFFFFFFF;
			let isUser = false;

			if (!pm) {
				const dstSel = this.sregs[dstSegIdx];
				const dstCache = this.segCache[dstSegIdx];
				if (dstCache.selector !== dstSel) {
					dstCache.selector = dstSel;
					dstCache.base = (dstSel << 4) >>> 0;
				}
				dstBase = dstCache.base;
				dstLimit = dstCache.limit;
				if (isMovs) {
					const srcSel = this.sregs[srcSegIdx];
					const srcCache = this.segCache[srcSegIdx];
					if (srcCache.selector !== srcSel) {
						srcCache.selector = srcSel;
						srcCache.base = (srcSel << 4) >>> 0;
					}
					srcBase = srcCache.base;
					srcLimit = srcCache.limit;
				}
			} else if (v86) {
				dstBase = (this.sregs[dstSegIdx] << 4) >>> 0;
				dstLimit = 0xFFFF;
				if (isMovs) {
					srcBase = (this.sregs[srcSegIdx] << 4) >>> 0;
					srcLimit = 0xFFFF;
				}
				isUser = true;
			} else {
				const dstSeg = this.segCache[dstSegIdx];
				if (!dstSeg.present || !isWritableSegment(dstSeg)) {
					segOk = false;
				} else {
					dstBase = dstSeg.base;
					if (isMovs) {
						const srcSeg = this.segCache[srcSegIdx];
						if (!srcSeg.present) segOk = false;
						else srcBase = srcSeg.base;
					}
					isUser = this.cpl === 3;
				}
			}

			if (segOk) {
				const ram = this.ram;
				const ramSize = this.memory.ramSize;
				const mmu = this.mmu;
				const maxOff = addr32 ? 0x100000000 : 0x10000;
				const dstLimBound = Math.min(maxOff, dstLimit + 1);
				const srcLimBound = Math.min(maxOff, srcLimit + 1);

				while (cnt > 0) {
					const dstOffRem = dstLimBound - di;
					if (dstOffRem < stepSize) break;
					const dstLin = (dstBase + di) >>> 0;
					const dstPageRem = 0x1000 - (dstLin & 0xFFF);
					let availBytes = dstOffRem < dstPageRem ? dstOffRem : dstPageRem;

					let srcLin = 0;
					if (isMovs) {
						const srcOffRem = srcLimBound - si;
						if (srcOffRem < stepSize) break;
						srcLin = (srcBase + si) >>> 0;
						const srcPageRem = 0x1000 - (srcLin & 0xFFF);
						const srcAvail = srcOffRem < srcPageRem ? srcOffRem : srcPageRem;
						if (srcAvail < availBytes) availBytes = srcAvail;
					}

					let chunkElems = Math.floor(availBytes / stepSize);
					if (chunkElems > cnt) chunkElems = cnt;

					if (chunkElems <= 0) {
						if (isMovs) {
							if (stepSize === 1) this.writeMem8(dstSegIdx, di, this.readMem8(srcSegIdx, si));
							else if (stepSize === 4) this.writeMem32(dstSegIdx, di, this.readMem32(srcSegIdx, si));
							else this.writeMem16(dstSegIdx, di, this.readMem16(srcSegIdx, si));
							si = addr32 ? ((si + stepSize) >>> 0) : ((si + stepSize) & 0xFFFF);
							if (addr32) this.regs[REG_ESI] = si;
							else this.regs[REG_ESI] = (this.regs[REG_ESI] & 0xFFFF0000) | si;
						} else {
							if (stepSize === 1) this.writeMem8(dstSegIdx, di, this.regs[REG_EAX] & 0xFF);
							else if (stepSize === 4) this.writeMem32(dstSegIdx, di, this.regs[REG_EAX] >>> 0);
							else this.writeMem16(dstSegIdx, di, this.regs[REG_EAX] & 0xFFFF);
						}
						di = addr32 ? ((di + stepSize) >>> 0) : ((di + stepSize) & 0xFFFF);
						cnt = (cnt - 1) >>> 0;
						if (addr32) {
							this.regs[REG_EDI] = di;
							this.regs[REG_ECX] = cnt;
						} else {
							this.regs[REG_EDI] = (this.regs[REG_EDI] & 0xFFFF0000) | di;
							this.regs[REG_ECX] = (this.regs[REG_ECX] & 0xFFFF0000) | (cnt & 0xFFFF);
						}
						continue;
					}

					const chunkBytes = chunkElems * stepSize;
					const dstPhys = mmu.translateFast(dstLin, true, isUser);
					if (
						dstPhys < 0 ||
						!(dstPhys < 0xA0000 || (dstPhys >= 0x100000 && dstPhys + chunkBytes <= ramSize))
					) {
						if (dstPhys < 0) {
							if (isMovs) {
								if (stepSize === 1) this.writeMem8(dstSegIdx, di, this.readMem8(srcSegIdx, si));
								else if (stepSize === 4) this.writeMem32(dstSegIdx, di, this.readMem32(srcSegIdx, si));
								else this.writeMem16(dstSegIdx, di, this.readMem16(srcSegIdx, si));
								si = addr32 ? ((si + stepSize) >>> 0) : ((si + stepSize) & 0xFFFF);
								if (addr32) this.regs[REG_ESI] = si;
								else this.regs[REG_ESI] = (this.regs[REG_ESI] & 0xFFFF0000) | si;
							} else {
								if (stepSize === 1) this.writeMem8(dstSegIdx, di, this.regs[REG_EAX] & 0xFF);
								else if (stepSize === 4) this.writeMem32(dstSegIdx, di, this.regs[REG_EAX] >>> 0);
								else this.writeMem16(dstSegIdx, di, this.regs[REG_EAX] & 0xFFFF);
							}
							di = addr32 ? ((di + stepSize) >>> 0) : ((di + stepSize) & 0xFFFF);
							cnt = (cnt - 1) >>> 0;
							if (addr32) {
								this.regs[REG_EDI] = di;
								this.regs[REG_ECX] = cnt;
							} else {
								this.regs[REG_EDI] = (this.regs[REG_EDI] & 0xFFFF0000) | di;
								this.regs[REG_ECX] = (this.regs[REG_ECX] & 0xFFFF0000) | (cnt & 0xFFFF);
							}
							continue;
						}
						break;
					}

					if (isMovs) {
						const srcPhys = mmu.translateFast(srcLin, false, isUser);
						if (
							srcPhys < 0 ||
							!(srcPhys < 0xA0000 || (srcPhys >= 0x100000 && srcPhys + chunkBytes <= ramSize))
						) {
							if (srcPhys < 0) {
								if (stepSize === 1) this.writeMem8(dstSegIdx, di, this.readMem8(srcSegIdx, si));
								else if (stepSize === 4) this.writeMem32(dstSegIdx, di, this.readMem32(srcSegIdx, si));
								else this.writeMem16(dstSegIdx, di, this.readMem16(srcSegIdx, si));
								si = addr32 ? ((si + stepSize) >>> 0) : ((si + stepSize) & 0xFFFF);
								di = addr32 ? ((di + stepSize) >>> 0) : ((di + stepSize) & 0xFFFF);
								cnt = (cnt - 1) >>> 0;
								if (addr32) {
									this.regs[REG_ESI] = si;
									this.regs[REG_EDI] = di;
									this.regs[REG_ECX] = cnt;
								} else {
									this.regs[REG_ESI] = (this.regs[REG_ESI] & 0xFFFF0000) | si;
									this.regs[REG_EDI] = (this.regs[REG_EDI] & 0xFFFF0000) | di;
									this.regs[REG_ECX] = (this.regs[REG_ECX] & 0xFFFF0000) | (cnt & 0xFFFF);
								}
								continue;
							}
							break;
						}
						// Forward overlap has repeat semantics on x86, not memmove.
						if (dstPhys > srcPhys && dstPhys < srcPhys + chunkBytes) {
							break;
						}
						if (this.hvWasm !== null && chunkBytes >= 64) {
							this.hvWasm.repMovsBulk(dstPhys, srcPhys, chunkBytes);
						} else {
							ram.copyWithin(dstPhys, srcPhys, srcPhys + chunkBytes);
						}
						si = addr32 ? ((si + chunkBytes) >>> 0) : ((si + chunkBytes) & 0xFFFF);
						if (addr32) this.regs[REG_ESI] = si;
						else this.regs[REG_ESI] = (this.regs[REG_ESI] & 0xFFFF0000) | si;
					} else {
						if (stepSize === 1) {
							if (this.hvWasm !== null && chunkBytes >= 64) {
								this.hvWasm.repStosB(dstPhys, this.regs[REG_EAX] & 0xFF, chunkBytes);
							} else {
								ram.fill(this.regs[REG_EAX] & 0xFF, dstPhys, dstPhys + chunkBytes);
							}
						} else if (stepSize === 4) {
							const val = this.regs[REG_EAX] >>> 0;
							if (this.hvWasm !== null && chunkElems >= 16) {
								this.hvWasm.repStosBulk(dstPhys, val, chunkElems);
							} else if ((dstPhys & 3) === 0) {
								this.memory.ram32.fill(val, dstPhys >>> 2, (dstPhys + chunkBytes) >>> 2);
							} else {
								for (let p = dstPhys, end = dstPhys + chunkBytes; p < end; p += 4) {
									this.ramView.setUint32(p, val, true);
								}
							}
						} else {
							const val = this.regs[REG_EAX] & 0xFFFF;
							if (this.hvWasm !== null && chunkElems >= 32) {
								this.hvWasm.repStosW(dstPhys, val, chunkElems);
							} else if ((dstPhys & 1) === 0) {
								this.memory.ram16.fill(val, dstPhys >>> 1, (dstPhys + chunkBytes) >>> 1);
							} else {
								for (let p = dstPhys, end = dstPhys + chunkBytes; p < end; p += 2) {
									this.ramView.setUint16(p, val, true);
								}
							}
						}
					}

					if (this.memory.hasJitPages && this.memory.jitCodePages[dstPhys >>> 12] !== 0) {
						if (this.memory.onSmcWrite !== null) {
							this.memory.onSmcWrite(dstPhys, chunkBytes);
						} else {
							this.memory.smcVersion++;
						}
					}

					di = addr32 ? ((di + chunkBytes) >>> 0) : ((di + chunkBytes) & 0xFFFF);
					cnt = (cnt - chunkElems) >>> 0;
					if (addr32) {
						this.regs[REG_EDI] = di;
						this.regs[REG_ECX] = cnt;
					} else {
						this.regs[REG_EDI] = (this.regs[REG_EDI] & 0xFFFF0000) | di;
						this.regs[REG_ECX] = (this.regs[REG_ECX] & 0xFFFF0000) | (cnt & 0xFFFF);
					}
				}
				if (cnt === 0) return;
			}
		}

		do {
			switch (op) {
				case 0x6C: // INSB
					this.writeMem8(dstSegIdx, di, this.memory.in8(this.dx));
					di = addr32 ? ((di + delta) >>> 0) : ((di + delta) & 0xFFFF);
					if (addr32) this.regs[REG_EDI] = di;
					else this.regs[REG_EDI] = (this.regs[REG_EDI] & 0xFFFF0000) | di;
					break;
				case 0x6D: // INSW / INSD
					if (op32) this.writeMem32(dstSegIdx, di, this.in32(this.dx));
					else this.writeMem16(dstSegIdx, di, this.memory.in16(this.dx));
					di = addr32 ? ((di + delta) >>> 0) : ((di + delta) & 0xFFFF);
					if (addr32) this.regs[REG_EDI] = di;
					else this.regs[REG_EDI] = (this.regs[REG_EDI] & 0xFFFF0000) | di;
					break;
				case 0x6E: // OUTSB
					this.memory.out8(this.dx, this.readMem8(srcSegIdx, si));
					si = addr32 ? ((si + delta) >>> 0) : ((si + delta) & 0xFFFF);
					if (addr32) this.regs[REG_ESI] = si;
					else this.regs[REG_ESI] = (this.regs[REG_ESI] & 0xFFFF0000) | si;
					break;
				case 0x6F: // OUTSW / OUTSD
					if (op32) this.out32(this.dx, this.readMem32(srcSegIdx, si));
					else this.memory.out16(this.dx, this.readMem16(srcSegIdx, si));
					si = addr32 ? ((si + delta) >>> 0) : ((si + delta) & 0xFFFF);
					if (addr32) this.regs[REG_ESI] = si;
					else this.regs[REG_ESI] = (this.regs[REG_ESI] & 0xFFFF0000) | si;
					break;
				case 0xA4: // MOVSB
					this.writeMem8(dstSegIdx, di, this.readMem8(srcSegIdx, si));
					si = addr32 ? ((si + delta) >>> 0) : ((si + delta) & 0xFFFF);
					di = addr32 ? ((di + delta) >>> 0) : ((di + delta) & 0xFFFF);
					if (addr32) {
						this.regs[REG_ESI] = si;
						this.regs[REG_EDI] = di;
					} else {
						this.regs[REG_ESI] = (this.regs[REG_ESI] & 0xFFFF0000) | si;
						this.regs[REG_EDI] = (this.regs[REG_EDI] & 0xFFFF0000) | di;
					}
					break;
				case 0xA5: // MOVSW / MOVSD
					if (op32) this.writeMem32(dstSegIdx, di, this.readMem32(srcSegIdx, si));
					else this.writeMem16(dstSegIdx, di, this.readMem16(srcSegIdx, si));
					si = addr32 ? ((si + delta) >>> 0) : ((si + delta) & 0xFFFF);
					di = addr32 ? ((di + delta) >>> 0) : ((di + delta) & 0xFFFF);
					if (addr32) {
						this.regs[REG_ESI] = si;
						this.regs[REG_EDI] = di;
					} else {
						this.regs[REG_ESI] = (this.regs[REG_ESI] & 0xFFFF0000) | si;
						this.regs[REG_EDI] = (this.regs[REG_EDI] & 0xFFFF0000) | di;
					}
					break;
				case 0xA6: { // CMPSB
					const a = this.readMem8(srcSegIdx, si);
					const b = this.readMem8(dstSegIdx, di);
					this.sub8(a, b, 0);
					si = addr32 ? ((si + delta) >>> 0) : ((si + delta) & 0xFFFF);
					di = addr32 ? ((di + delta) >>> 0) : ((di + delta) & 0xFFFF);
					if (addr32) {
						this.regs[REG_ESI] = si;
						this.regs[REG_EDI] = di;
					} else {
						this.regs[REG_ESI] = (this.regs[REG_ESI] & 0xFFFF0000) | si;
						this.regs[REG_EDI] = (this.regs[REG_EDI] & 0xFFFF0000) | di;
					}
					break;
				}
				case 0xA7: { // CMPSW / CMPSD
					if (op32) {
						const a = this.readMem32(srcSegIdx, si);
						const b = this.readMem32(dstSegIdx, di);
						this.sub32(a, b, 0);
					} else {
						const a = this.readMem16(srcSegIdx, si);
						const b = this.readMem16(dstSegIdx, di);
						this.sub16(a, b, 0);
					}
					si = addr32 ? ((si + delta) >>> 0) : ((si + delta) & 0xFFFF);
					di = addr32 ? ((di + delta) >>> 0) : ((di + delta) & 0xFFFF);
					if (addr32) {
						this.regs[REG_ESI] = si;
						this.regs[REG_EDI] = di;
					} else {
						this.regs[REG_ESI] = (this.regs[REG_ESI] & 0xFFFF0000) | si;
						this.regs[REG_EDI] = (this.regs[REG_EDI] & 0xFFFF0000) | di;
					}
					break;
				}
				case 0xAA: // STOSB
					this.writeMem8(dstSegIdx, di, this.al);
					di = addr32 ? ((di + delta) >>> 0) : ((di + delta) & 0xFFFF);
					if (addr32) this.regs[REG_EDI] = di;
					else this.regs[REG_EDI] = (this.regs[REG_EDI] & 0xFFFF0000) | di;
					break;
				case 0xAB: // STOSW / STOSD
					if (op32) this.writeMem32(dstSegIdx, di, this.eax);
					else this.writeMem16(dstSegIdx, di, this.ax);
					di = addr32 ? ((di + delta) >>> 0) : ((di + delta) & 0xFFFF);
					if (addr32) this.regs[REG_EDI] = di;
					else this.regs[REG_EDI] = (this.regs[REG_EDI] & 0xFFFF0000) | di;
					break;
				case 0xAC: // LODSB
					this.al = this.readMem8(srcSegIdx, si);
					si = addr32 ? ((si + delta) >>> 0) : ((si + delta) & 0xFFFF);
					if (addr32) this.regs[REG_ESI] = si;
					else this.regs[REG_ESI] = (this.regs[REG_ESI] & 0xFFFF0000) | si;
					break;
				case 0xAD: // LODSW / LODSD
					if (op32) this.eax = this.readMem32(srcSegIdx, si);
					else this.ax = this.readMem16(srcSegIdx, si);
					si = addr32 ? ((si + delta) >>> 0) : ((si + delta) & 0xFFFF);
					if (addr32) this.regs[REG_ESI] = si;
					else this.regs[REG_ESI] = (this.regs[REG_ESI] & 0xFFFF0000) | si;
					break;
				case 0xAE: { // SCASB
					const b = this.readMem8(dstSegIdx, di);
					this.sub8(this.al, b, 0);
					di = addr32 ? ((di + delta) >>> 0) : ((di + delta) & 0xFFFF);
					if (addr32) this.regs[REG_EDI] = di;
					else this.regs[REG_EDI] = (this.regs[REG_EDI] & 0xFFFF0000) | di;
					break;
				}
				case 0xAF: { // SCASW / SCASD
					if (op32) {
						const b = this.readMem32(dstSegIdx, di);
						this.sub32(this.eax, b, 0);
					} else {
						const b = this.readMem16(dstSegIdx, di);
						this.sub16(this.ax, b, 0);
					}
					di = addr32 ? ((di + delta) >>> 0) : ((di + delta) & 0xFFFF);
					if (addr32) this.regs[REG_EDI] = di;
					else this.regs[REG_EDI] = (this.regs[REG_EDI] & 0xFFFF0000) | di;
					break;
				}
			}

			if (!isRep) break;
			cnt = (cnt - 1) >>> 0;
			if (addr32) {
				this.regs[REG_ECX] = cnt;
			} else {
				cnt &= 0xFFFF;
				this.regs[REG_ECX] = (this.regs[REG_ECX] & 0xFFFF0000) | cnt;
			}
			if (cnt === 0) break;
			if (isCompare) {
				const zf = this.getFlag(FLAG_ZF);
				if (this.repPrefix === 0xF3 && !zf) break; // REPE
				if (this.repPrefix === 0xF2 && zf) break;  // REPNE
			}
		} while (true);
	}
}
