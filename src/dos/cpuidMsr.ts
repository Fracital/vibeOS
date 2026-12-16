// Modern x86-64 Unified MSR Bank and Intel Core CPUID Controller.
// Self-contained architectural modules for 64-bit OS boot (Windows, Linux, BSD)
// with Hyper-V and x2APIC delegation hooks.

export const MASK64 = 0xFFFFFFFFFFFFFFFFn;
export const MASK32 = 0xFFFFFFFFn;

// Architectural MSR addresses
export const MSR_IA32_APIC_BASE = 0x0000001B;
export const MSR_IA32_SPEC_CTRL = 0x00000048;
export const MSR_IA32_PRED_CMD = 0x00000049;
export const MSR_IA32_BIOS_SIGN_ID = 0x0000008B;
export const MSR_IA32_MTRRCAP = 0x000000FE;
export const MSR_IA32_ARCH_CAPABILITIES = 0x0000010A;
export const MSR_IA32_SYSENTER_CS = 0x00000174;
export const MSR_IA32_SYSENTER_ESP = 0x00000175;
export const MSR_IA32_SYSENTER_EIP = 0x00000176;
export const MSR_IA32_MISC_ENABLE = 0x000001A0;

export const MSR_IA32_MTRR_PHYSBASE0 = 0x00000200;
export const MSR_IA32_MTRR_PHYSMASK0 = 0x00000201;
export const MSR_IA32_MTRR_PHYS_END = 0x0000020F;

export const MSR_IA32_MTRR_FIX64K_00000 = 0x00000250;
export const MSR_IA32_MTRR_FIX16K_80000 = 0x00000258;
export const MSR_IA32_MTRR_FIX16K_A0000 = 0x00000259;
export const MSR_IA32_MTRR_FIX4K_C0000 = 0x00000268;
export const MSR_IA32_MTRR_FIX4K_F8000 = 0x0000026F;

export const MSR_IA32_PAT = 0x00000277;
export const MSR_IA32_MTRR_DEF_TYPE = 0x000002FF;
export const MSR_IA32_TSC_DEADLINE = 0x000006E0;

export const MSR_IA32_X2APIC_START = 0x00000800;
export const MSR_IA32_X2APIC_END = 0x0000083F;

export const MSR_IA32_XSS = 0x00000DA0;

export const MSR_HV_START = 0x40000000;
export const MSR_HV_END = 0x400000FF;

export const MSR_IA32_EFER = 0xC0000080;
export const MSR_IA32_STAR = 0xC0000081;
export const MSR_IA32_LSTAR = 0xC0000082;
export const MSR_IA32_CSTAR = 0xC0000083;
export const MSR_IA32_SFMASK = 0xC0000084;
export const MSR_IA32_FS_BASE = 0xC0000100;
export const MSR_IA32_GS_BASE = 0xC0000101;
export const MSR_IA32_KERNEL_GS_BASE = 0xC0000102;
export const MSR_IA32_TSC_AUX = 0xC0000103;

// IA32_APIC_BASE bits
export const APIC_BASE_BSP = 1n << 8n;
export const APIC_BASE_EXTD = 1n << 10n;
export const APIC_BASE_ENABLE = 1n << 11n;
export const APIC_BASE_DEFAULT_BSP = 0x00000000FEE00900n;
export const APIC_BASE_DEFAULT_AP = 0x00000000FEE00800n;

// IA32_EFER bits
export const EFER_SCE = 1n << 0n;
export const EFER_LME = 1n << 8n;
export const EFER_LMA = 1n << 10n;
export const EFER_NXE = 1n << 11n;
export const EFER_WRITABLE_MASK = EFER_SCE | EFER_LME | EFER_NXE;

// Default architectural MSR reset values
export const DEFAULT_MTRRCAP = 0x0000000000000508n; // 8 variable MTRRs, fixed MTRRs, WC
export const DEFAULT_PAT = 0x0007040600070406n; // WB, WT, UC-, UC repeated
export const DEFAULT_MTRR_DEF_TYPE = 0x0000000000000C06n; // E=1, FE=1, default WB (6)
export const DEFAULT_MISC_ENABLE = 0x0000000000040081n; // Fast strings, perfmon, MONITOR FSM
export const DEFAULT_BIOS_SIGN_ID = 0x000000EA00000000n;
export const DEFAULT_ARCH_CAPABILITIES = 0x000000000000013Bn; // RDCL_NO, IBRS_ALL, SKIP_L1DFL, SSB_NO, MDS_NO, TAA_NO

// CR4 bits relevant to CPUID / XSAVE / FSGSBASE
export const CR4_PAE_BIT = 1n << 5n;
export const CR4_OSFXSR_BIT = 1n << 9n;
export const CR4_OSXMMEXCPT_BIT = 1n << 10n;
export const CR4_FSGSBASE_BIT = 1n << 16n;
export const CR4_PCIDE_BIT = 1n << 17n;
export const CR4_OSXSAVE_BIT = 1n << 18n;
export const CR4_SMEP_BIT = 1n << 20n;
export const CR4_SMAP_BIT = 1n << 21n;

// XCR0 feature bits
export const XCR0_X87 = 1n << 0n;
export const XCR0_SSE = 1n << 1n;
export const XCR0_AVX = 1n << 2n;
export const XCR0_SUPPORTED_MASK = XCR0_X87 | XCR0_SSE | XCR0_AVX;

export interface MsrLoHi {
	lo: number;
	hi: number;
}

export interface EferFlags {
	sce: boolean;
	lme: boolean;
	lma: boolean;
	nxe: boolean;
}

export interface UnifiedMsrBankOptions {
	isBsp?: boolean;
	apicBase?: bigint;
	biosSignId?: bigint;
	archCapabilities?: bigint;
	onX2ApicRead?: (regOffset: number) => bigint;
	onX2ApicWrite?: (regOffset: number, value: bigint) => void;
	onHyperVRead?: (msrId: number) => bigint | null;
	onHyperVWrite?: (msrId: number, value: bigint) => boolean;
	onTscDeadlineWrite?: (deadline: bigint) => void;
}

export function isCanonical48(addr: bigint): boolean {
	const masked = addr & MASK64;
	const signBit = (masked >> 47n) & 1n;
	const upper = masked >> 48n;
	return signBit === 0n ? upper === 0n : upper === 0xFFFFn;
}

export function splitU64(val: bigint): MsrLoHi {
	const v = val & MASK64;
	return {
		lo: Number(v & MASK32) >>> 0,
		hi: Number((v >> 32n) & MASK32) >>> 0,
	};
}

export function joinU64(lo: number, hi: number): bigint {
	return ((BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0)) & MASK64;
}

export class UnifiedMsrBank {
	apicBase: bigint;
	specCtrl: bigint;
	biosSignId: bigint;
	readonly mtrrCap: bigint;
	readonly archCapabilities: bigint;
	sysenterCs: bigint;
	sysenterEsp: bigint;
	sysenterEip: bigint;
	miscEnable: bigint;

	readonly mtrrPhysBase: BigUint64Array;
	readonly mtrrPhysMask: BigUint64Array;
	mtrrFix64k: bigint;
	readonly mtrrFix16k: BigUint64Array;
	readonly mtrrFix4k: BigUint64Array;

	pat: bigint;
	mtrrDefType: bigint;
	tscDeadline: bigint;
	xss: bigint;

	efer: bigint;
	star: bigint;
	lstar: bigint;
	cstar: bigint;
	sfmask: bigint;
	fsBase: bigint;
	gsBase: bigint;
	kernelGsBase: bigint;
	tscAux: bigint;

	private readonly defaultApicBase: bigint;
	private readonly defaultBiosSignId: bigint;
	private readonly onX2ApicRead?: (regOffset: number) => bigint;
	private readonly onX2ApicWrite?: (regOffset: number, value: bigint) => void;
	private readonly onHyperVRead?: (msrId: number) => bigint | null;
	private readonly onHyperVWrite?: (msrId: number, value: bigint) => boolean;
	private readonly onTscDeadlineWrite?: (deadline: bigint) => void;
	private readonly customMsrs: Map<number, bigint>;

	constructor(options?: UnifiedMsrBankOptions) {
		const isBsp = options?.isBsp ?? true;
		this.defaultApicBase =
			options?.apicBase !== undefined
				? options.apicBase & MASK64
				: isBsp
					? APIC_BASE_DEFAULT_BSP
					: APIC_BASE_DEFAULT_AP;
		this.defaultBiosSignId = (options?.biosSignId ?? DEFAULT_BIOS_SIGN_ID) & MASK64;
		this.mtrrCap = DEFAULT_MTRRCAP;
		this.archCapabilities = (options?.archCapabilities ?? DEFAULT_ARCH_CAPABILITIES) & MASK64;
		this.onX2ApicRead = options?.onX2ApicRead;
		this.onX2ApicWrite = options?.onX2ApicWrite;
		this.onHyperVRead = options?.onHyperVRead;
		this.onHyperVWrite = options?.onHyperVWrite;
		this.onTscDeadlineWrite = options?.onTscDeadlineWrite;

		this.apicBase = this.defaultApicBase;
		this.specCtrl = 0n;
		this.biosSignId = this.defaultBiosSignId;
		this.sysenterCs = 0n;
		this.sysenterEsp = 0n;
		this.sysenterEip = 0n;
		this.miscEnable = DEFAULT_MISC_ENABLE;

		this.mtrrPhysBase = new BigUint64Array(8);
		this.mtrrPhysMask = new BigUint64Array(8);
		this.mtrrFix64k = 0n;
		this.mtrrFix16k = new BigUint64Array(2);
		this.mtrrFix4k = new BigUint64Array(8);

		this.pat = DEFAULT_PAT;
		this.mtrrDefType = DEFAULT_MTRR_DEF_TYPE;
		this.tscDeadline = 0n;
		this.xss = 0n;

		this.efer = 0n;
		this.star = 0n;
		this.lstar = 0n;
		this.cstar = 0n;
		this.sfmask = 0n;
		this.fsBase = 0n;
		this.gsBase = 0n;
		this.kernelGsBase = 0n;
		this.tscAux = 0n;

		this.customMsrs = new Map<number, bigint>();
	}

	reset(): void {
		this.apicBase = this.defaultApicBase;
		this.specCtrl = 0n;
		this.biosSignId = this.defaultBiosSignId;
		this.sysenterCs = 0n;
		this.sysenterEsp = 0n;
		this.sysenterEip = 0n;
		this.miscEnable = DEFAULT_MISC_ENABLE;

		this.mtrrPhysBase.fill(0n);
		this.mtrrPhysMask.fill(0n);
		this.mtrrFix64k = 0n;
		this.mtrrFix16k.fill(0n);
		this.mtrrFix4k.fill(0n);

		this.pat = DEFAULT_PAT;
		this.mtrrDefType = DEFAULT_MTRR_DEF_TYPE;
		this.tscDeadline = 0n;
		this.xss = 0n;

		this.efer = 0n;
		this.star = 0n;
		this.lstar = 0n;
		this.cstar = 0n;
		this.sfmask = 0n;
		this.fsBase = 0n;
		this.gsBase = 0n;
		this.kernelGsBase = 0n;
		this.tscAux = 0n;

		this.customMsrs.clear();
	}

	// Update IA32_EFER.LMA according to Intel SDM: LMA = LME && CR0.PG && CR4.PAE.
	updateLma(cr0Pg: boolean, cr4Pae: boolean): boolean {
		const lme = (this.efer & EFER_LME) !== 0n;
		const lma = lme && cr0Pg && cr4Pae;
		if (lma) {
			this.efer |= EFER_LMA;
		} else {
			this.efer &= ~EFER_LMA;
		}
		return lma;
	}

	getEferFlags(): EferFlags {
		return {
			sce: (this.efer & EFER_SCE) !== 0n,
			lme: (this.efer & EFER_LME) !== 0n,
			lma: (this.efer & EFER_LMA) !== 0n,
			nxe: (this.efer & EFER_NXE) !== 0n,
		};
	}

	swapGs(): void {
		const tmp = this.gsBase;
		this.gsBase = this.kernelGsBase;
		this.kernelGsBase = tmp;
	}

	read(msr: number): bigint {
		const id = msr >>> 0;

		if (id >= MSR_IA32_MTRR_PHYSBASE0 && id <= MSR_IA32_MTRR_PHYS_END) {
			const idx = (id - MSR_IA32_MTRR_PHYSBASE0) >>> 1;
			return (id & 1) === 0 ? this.mtrrPhysBase[idx] : this.mtrrPhysMask[idx];
		}

		if (id >= MSR_IA32_MTRR_FIX4K_C0000 && id <= MSR_IA32_MTRR_FIX4K_F8000) {
			return this.mtrrFix4k[id - MSR_IA32_MTRR_FIX4K_C0000];
		}

		if (id >= MSR_IA32_X2APIC_START && id <= MSR_IA32_X2APIC_END) {
			const regOffset = (id - MSR_IA32_X2APIC_START) << 4;
			if (this.onX2ApicRead) {
				return this.onX2ApicRead(regOffset) & MASK64;
			}
			return this.customMsrs.get(id) ?? 0n;
		}

		if (id >= MSR_HV_START && id <= MSR_HV_END) {
			if (this.onHyperVRead) {
				const delegated = this.onHyperVRead(id);
				if (delegated !== null) return delegated & MASK64;
			}
			return this.customMsrs.get(id) ?? 0n;
		}

		switch (id) {
			case MSR_IA32_APIC_BASE:
				return this.apicBase;
			case MSR_IA32_SPEC_CTRL:
				return this.specCtrl;
			case MSR_IA32_PRED_CMD:
				return 0n;
			case MSR_IA32_BIOS_SIGN_ID:
				return this.biosSignId;
			case MSR_IA32_MTRRCAP:
				return this.mtrrCap;
			case MSR_IA32_ARCH_CAPABILITIES:
				return this.archCapabilities;
			case MSR_IA32_SYSENTER_CS:
				return this.sysenterCs;
			case MSR_IA32_SYSENTER_ESP:
				return this.sysenterEsp;
			case MSR_IA32_SYSENTER_EIP:
				return this.sysenterEip;
			case MSR_IA32_MISC_ENABLE:
				return this.miscEnable;
			case MSR_IA32_MTRR_FIX64K_00000:
				return this.mtrrFix64k;
			case MSR_IA32_MTRR_FIX16K_80000:
				return this.mtrrFix16k[0];
			case MSR_IA32_MTRR_FIX16K_A0000:
				return this.mtrrFix16k[1];
			case MSR_IA32_PAT:
				return this.pat;
			case MSR_IA32_MTRR_DEF_TYPE:
				return this.mtrrDefType;
			case MSR_IA32_TSC_DEADLINE:
				return this.tscDeadline;
			case MSR_IA32_XSS:
				return this.xss;
			case MSR_IA32_EFER:
				return this.efer;
			case MSR_IA32_STAR:
				return this.star;
			case MSR_IA32_LSTAR:
				return this.lstar;
			case MSR_IA32_CSTAR:
				return this.cstar;
			case MSR_IA32_SFMASK:
				return this.sfmask;
			case MSR_IA32_FS_BASE:
				return this.fsBase;
			case MSR_IA32_GS_BASE:
				return this.gsBase;
			case MSR_IA32_KERNEL_GS_BASE:
				return this.kernelGsBase;
			case MSR_IA32_TSC_AUX:
				return this.tscAux;
			default:
				return this.customMsrs.get(id) ?? 0n;
		}
	}

	write(msr: number, value: bigint): void {
		const id = msr >>> 0;
		const val = value & MASK64;

		if (id >= MSR_IA32_MTRR_PHYSBASE0 && id <= MSR_IA32_MTRR_PHYS_END) {
			const idx = (id - MSR_IA32_MTRR_PHYSBASE0) >>> 1;
			if ((id & 1) === 0) {
				this.mtrrPhysBase[idx] = val;
			} else {
				this.mtrrPhysMask[idx] = val;
			}
			return;
		}

		if (id >= MSR_IA32_MTRR_FIX4K_C0000 && id <= MSR_IA32_MTRR_FIX4K_F8000) {
			this.mtrrFix4k[id - MSR_IA32_MTRR_FIX4K_C0000] = val;
			return;
		}

		if (id >= MSR_IA32_X2APIC_START && id <= MSR_IA32_X2APIC_END) {
			const regOffset = (id - MSR_IA32_X2APIC_START) << 4;
			if (this.onX2ApicWrite) {
				this.onX2ApicWrite(regOffset, val);
				return;
			}
			this.customMsrs.set(id, val);
			return;
		}

		if (id >= MSR_HV_START && id <= MSR_HV_END) {
			if (this.onHyperVWrite && this.onHyperVWrite(id, val)) {
				return;
			}
			this.customMsrs.set(id, val);
			return;
		}

		switch (id) {
			case MSR_IA32_APIC_BASE:
				this.apicBase = val;
				return;
			case MSR_IA32_SPEC_CTRL:
				this.specCtrl = val & 0x7n; // IBRS, STIBP, SSBD
				return;
			case MSR_IA32_PRED_CMD:
				// Write-only predictor barrier command (IBPB); architectural NOP here.
				return;
			case MSR_IA32_BIOS_SIGN_ID:
				// Software writes 0 before CPUID leaf 1 to probe microcode signature.
				this.biosSignId = val === 0n ? this.defaultBiosSignId : val;
				return;
			case MSR_IA32_MTRRCAP:
			case MSR_IA32_ARCH_CAPABILITIES:
				// Read-only capability MSRs ignore writes.
				return;
			case MSR_IA32_SYSENTER_CS:
				this.sysenterCs = val & 0xFFFFn;
				return;
			case MSR_IA32_SYSENTER_ESP:
				this.sysenterEsp = val;
				return;
			case MSR_IA32_SYSENTER_EIP:
				this.sysenterEip = val;
				return;
			case MSR_IA32_MISC_ENABLE:
				this.miscEnable = val;
				return;
			case MSR_IA32_MTRR_FIX64K_00000:
				this.mtrrFix64k = val;
				return;
			case MSR_IA32_MTRR_FIX16K_80000:
				this.mtrrFix16k[0] = val;
				return;
			case MSR_IA32_MTRR_FIX16K_A0000:
				this.mtrrFix16k[1] = val;
				return;
			case MSR_IA32_PAT:
				this.pat = val;
				return;
			case MSR_IA32_MTRR_DEF_TYPE:
				this.mtrrDefType = val & 0x0CFFn;
				return;
			case MSR_IA32_TSC_DEADLINE:
				this.tscDeadline = val;
				if (this.onTscDeadlineWrite) {
					this.onTscDeadlineWrite(val);
				}
				return;
			case MSR_IA32_XSS:
				this.xss = val;
				return;
			case MSR_IA32_EFER: {
				// Preserve hardware-managed LMA bit; update writable SCE/LME/NXE bits.
				const preservedLma = this.efer & EFER_LMA;
				this.efer = (val & EFER_WRITABLE_MASK) | preservedLma;
				return;
			}
			case MSR_IA32_STAR:
				this.star = val;
				return;
			case MSR_IA32_LSTAR:
				this.lstar = val;
				return;
			case MSR_IA32_CSTAR:
				this.cstar = val;
				return;
			case MSR_IA32_SFMASK:
				this.sfmask = val & MASK32;
				return;
			case MSR_IA32_FS_BASE:
				this.fsBase = val;
				return;
			case MSR_IA32_GS_BASE:
				this.gsBase = val;
				return;
			case MSR_IA32_KERNEL_GS_BASE:
				this.kernelGsBase = val;
				return;
			case MSR_IA32_TSC_AUX:
				this.tscAux = val & MASK32;
				return;
			default:
				this.customMsrs.set(id, val);
				return;
		}
	}

	readLoHi(msr: number): MsrLoHi {
		return splitU64(this.read(msr));
	}

	writeLoHi(msr: number, lo: number, hi: number): void {
		this.write(msr, joinU64(lo, hi));
	}
}

// ============================================================================
// CPUID Controller
// ============================================================================

export interface CpuIdResult {
	eax: number;
	ebx: number;
	ecx: number;
	edx: number;
}

export interface CpuIdConfig {
	vendor?: string;
	brandString?: string;
	family?: number;
	model?: number;
	stepping?: number;
	cpuCount?: number;
	threadsPerCore?: number;
	apicId?: number;
	physAddrBits?: number;
	virtAddrBits?: number;
	crystalHz?: number;
	tscNumerator?: number;
	tscDenominator?: number;
	baseMhz?: number;
	maxMhz?: number;
	busMhz?: number;
	hypervisorPresent?: boolean;
	x2apic?: boolean;
	tscDeadline?: boolean;
	maxBasicLeaf?: number;
	getCr4?: () => bigint;
	getXcr0?: () => bigint;
	getXss?: () => bigint;
	getApicId?: () => number;
	onHyperVCpuid?: (leaf: number, subleaf: number) => CpuIdResult | null;
}

// Leaf 0x01 ECX feature bits
export const CPUID_1_ECX_SSE3 = 1 << 0;
export const CPUID_1_ECX_PCLMULQDQ = 1 << 1;
export const CPUID_1_ECX_SSSE3 = 1 << 9;
export const CPUID_1_ECX_FMA = 1 << 12;
export const CPUID_1_ECX_CX16 = 1 << 13;
export const CPUID_1_ECX_PCID = 1 << 17;
export const CPUID_1_ECX_SSE4_1 = 1 << 19;
export const CPUID_1_ECX_SSE4_2 = 1 << 20;
export const CPUID_1_ECX_X2APIC = 1 << 21;
export const CPUID_1_ECX_MOVBE = 1 << 22;
export const CPUID_1_ECX_POPCNT = 1 << 23;
export const CPUID_1_ECX_TSC_DEADLINE = 1 << 24;
export const CPUID_1_ECX_AES = 1 << 25;
export const CPUID_1_ECX_XSAVE = 1 << 26;
export const CPUID_1_ECX_OSXSAVE = 1 << 27;
export const CPUID_1_ECX_AVX = 1 << 28;
export const CPUID_1_ECX_F16C = 1 << 29;
export const CPUID_1_ECX_RDRAND = 1 << 30;
export const CPUID_1_ECX_HYPERVISOR = 1 << 31;

// Leaf 0x01 EDX feature bits
export const CPUID_1_EDX_FPU = 1 << 0;
export const CPUID_1_EDX_VME = 1 << 1;
export const CPUID_1_EDX_DE = 1 << 2;
export const CPUID_1_EDX_PSE = 1 << 3;
export const CPUID_1_EDX_TSC = 1 << 4;
export const CPUID_1_EDX_MSR = 1 << 5;
export const CPUID_1_EDX_PAE = 1 << 6;
export const CPUID_1_EDX_MCE = 1 << 7;
export const CPUID_1_EDX_CX8 = 1 << 8;
export const CPUID_1_EDX_APIC = 1 << 9;
export const CPUID_1_EDX_SEP = 1 << 11;
export const CPUID_1_EDX_MTRR = 1 << 12;
export const CPUID_1_EDX_PGE = 1 << 13;
export const CPUID_1_EDX_MCA = 1 << 14;
export const CPUID_1_EDX_CMOV = 1 << 15;
export const CPUID_1_EDX_PAT = 1 << 16;
export const CPUID_1_EDX_PSE36 = 1 << 17;
export const CPUID_1_EDX_CLFSH = 1 << 19;
export const CPUID_1_EDX_MMX = 1 << 23;
export const CPUID_1_EDX_FXSR = 1 << 24;
export const CPUID_1_EDX_SSE = 1 << 25;
export const CPUID_1_EDX_SSE2 = 1 << 26;
export const CPUID_1_EDX_HTT = 1 << 28;

// Leaf 0x07 subleaf 0 EBX feature bits
export const CPUID_7_EBX_FSGSBASE = 1 << 0;
export const CPUID_7_EBX_TSC_ADJUST = 1 << 1;
export const CPUID_7_EBX_BMI1 = 1 << 3;
export const CPUID_7_EBX_AVX2 = 1 << 5;
export const CPUID_7_EBX_SMEP = 1 << 7;
export const CPUID_7_EBX_BMI2 = 1 << 8;
export const CPUID_7_EBX_ERMS = 1 << 9;
export const CPUID_7_EBX_INVPCID = 1 << 10;
export const CPUID_7_EBX_RDSEED = 1 << 18;
export const CPUID_7_EBX_ADX = 1 << 19;
export const CPUID_7_EBX_SMAP = 1 << 20;
export const CPUID_7_EBX_CLFLUSHOPT = 1 << 23;
export const CPUID_7_EBX_SHA = 1 << 29;

// Leaf 0x07 subleaf 0 ECX feature bits
export const CPUID_7_ECX_RDPID = 1 << 22;

// Leaf 0x07 subleaf 0 EDX feature bits
export const CPUID_7_EDX_IBRS_IBPB = 1 << 26;
export const CPUID_7_EDX_STIBP = 1 << 27;
export const CPUID_7_EDX_ARCH_CAPABILITIES = 1 << 29;
export const CPUID_7_EDX_SSBD = 1 << 31;

// Extended leaf 0x80000001 ECX / EDX feature bits
export const CPUID_EXT1_ECX_LAHF_LM = 1 << 0;
export const CPUID_EXT1_ECX_LZCNT = 1 << 5;
export const CPUID_EXT1_ECX_PREFETCHW = 1 << 8;

export const CPUID_EXT1_EDX_SYSCALL = 1 << 11;
export const CPUID_EXT1_EDX_NX = 1 << 20;
export const CPUID_EXT1_EDX_PDPE1GB = 1 << 26;
export const CPUID_EXT1_EDX_RDTSCP = 1 << 27;
export const CPUID_EXT1_EDX_LM = 1 << 29;

const XSAVE_BASE_SIZE = 576; // 512 legacy + 64 XSAVE header
const XSAVE_YMM_HI_OFFSET = 576;
const XSAVE_YMM_HI_SIZE = 256;
const XSAVE_MAX_SIZE = XSAVE_BASE_SIZE + XSAVE_YMM_HI_SIZE; // 832 bytes

const MAX_BASIC_LEAF = 0x1F;
const MAX_EXTENDED_LEAF = 0x80000008;

function packAscii4(str: string, offset: number): number {
	let word = 0;
	for (let i = 0; i < 4; i++) {
		const idx = offset + i;
		const code = idx < str.length ? str.charCodeAt(idx) & 0xFF : 0;
		word |= code << (i * 8);
	}
	return word >>> 0;
}

function ceilLog2(n: number): number {
	if (n <= 1) return 0;
	let shift = 0;
	let v = 1;
	while (v < n) {
		v <<= 1;
		shift++;
	}
	return shift;
}

function nextPow2(n: number): number {
	return 1 << ceilLog2(Math.max(1, n));
}

export class CpuIdController {
	readonly vendor: string;
	readonly brandString: string;
	readonly family: number;
	readonly model: number;
	readonly stepping: number;
	readonly cpuCount: number;
	readonly threadsPerCore: number;
	readonly coresPerPackage: number;
	readonly physAddrBits: number;
	readonly virtAddrBits: number;
	readonly crystalHz: number;
	readonly tscNumerator: number;
	readonly tscDenominator: number;
	readonly baseMhz: number;
	readonly maxMhz: number;
	readonly busMhz: number;
	readonly hypervisorPresent: boolean;
	readonly x2apic: boolean;
	readonly tscDeadline: boolean;
	readonly maxBasicLeaf: number;

	apicId: number;
	cr4Osxsave: boolean;
	xcr0: bigint;
	xss: bigint;

	private readonly getCr4?: () => bigint;
	private readonly getXcr0?: () => bigint;
	private readonly getXss?: () => bigint;
	private readonly getApicId?: () => number;
	private readonly onHyperVCpuid?: (leaf: number, subleaf: number) => CpuIdResult | null;

	private readonly vendorEbx: number;
	private readonly vendorEdx: number;
	private readonly vendorEcx: number;
	private readonly brandWords: Uint32Array;

	constructor(config?: CpuIdConfig) {
		this.vendor = (config?.vendor ?? 'GenuineIntel').padEnd(12, ' ').slice(0, 12);
		this.brandString = (config?.brandString ?? 'Intel(R) Core(TM) i7-10700K CPU @ 3.00GHz').slice(
			0,
			48,
		);
		this.family = config?.family ?? 6;
		this.model = config?.model ?? 0xA5;
		this.stepping = config?.stepping ?? 5;

		this.cpuCount = Math.max(1, Math.min(255, Math.floor(config?.cpuCount ?? 1)));
		this.threadsPerCore = Math.max(
			1,
			Math.min(this.cpuCount, Math.floor(config?.threadsPerCore ?? 1)),
		);
		this.coresPerPackage = Math.max(1, Math.ceil(this.cpuCount / this.threadsPerCore));

		this.apicId = (config?.apicId ?? 0) >>> 0;
		this.physAddrBits = config?.physAddrBits ?? 40;
		this.virtAddrBits = config?.virtAddrBits ?? 48;

		// 24 MHz crystal * 250 / 2 = 3.0 GHz nominal TSC
		this.crystalHz = (config?.crystalHz ?? 24_000_000) >>> 0;
		this.tscNumerator = (config?.tscNumerator ?? 250) >>> 0;
		this.tscDenominator = (config?.tscDenominator ?? 2) >>> 0;
		this.baseMhz = (config?.baseMhz ?? 3000) & 0xFFFF;
		this.maxMhz = (config?.maxMhz ?? 4800) & 0xFFFF;
		this.busMhz = (config?.busMhz ?? 100) & 0xFFFF;
		this.hypervisorPresent = config?.hypervisorPresent ?? false;
		this.x2apic = config?.x2apic ?? false;
		this.tscDeadline = config?.tscDeadline ?? false;
		this.maxBasicLeaf =
			config?.maxBasicLeaf !== undefined
				? Math.max(1, Math.min(MAX_BASIC_LEAF, Math.floor(config.maxBasicLeaf)))
				: MAX_BASIC_LEAF;

		this.cr4Osxsave = false;
		this.xcr0 = XCR0_X87;
		this.xss = 0n;

		this.getCr4 = config?.getCr4;
		this.getXcr0 = config?.getXcr0;
		this.getXss = config?.getXss;
		this.getApicId = config?.getApicId;
		this.onHyperVCpuid = config?.onHyperVCpuid;

		this.vendorEbx = packAscii4(this.vendor, 0);
		this.vendorEdx = packAscii4(this.vendor, 4);
		this.vendorEcx = packAscii4(this.vendor, 8);

		this.brandWords = new Uint32Array(12);
		for (let i = 0; i < 12; i++) {
			this.brandWords[i] = packAscii4(this.brandString, i * 4);
		}
	}

	setOsxsave(enabled: boolean): void {
		this.cr4Osxsave = enabled;
	}

	setXcr0(value: bigint): void {
		this.xcr0 = value & XCR0_SUPPORTED_MASK;
	}

	setXss(value: bigint): void {
		this.xss = value & MASK64;
	}

	private currentOsxsave(): boolean {
		if (this.getCr4) {
			return (this.getCr4() & CR4_OSXSAVE_BIT) !== 0n;
		}
		return this.cr4Osxsave;
	}

	private currentXcr0(): bigint {
		return (this.getXcr0 ? this.getXcr0() : this.xcr0) & XCR0_SUPPORTED_MASK;
	}

	private currentXss(): bigint {
		return (this.getXss ? this.getXss() : this.xss) & MASK64;
	}

	private currentApicId(): number {
		return (this.getApicId ? this.getApicId() : this.apicId) >>> 0;
	}

	private computeXsaveSize(featureMask: bigint): number {
		let size = XSAVE_BASE_SIZE;
		if ((featureMask & XCR0_AVX) !== 0n) {
			size = XSAVE_YMM_HI_OFFSET + XSAVE_YMM_HI_SIZE;
		}
		return size;
	}

	private computeSignatureEax(): number {
		const stepping = this.stepping & 0x0F;
		const baseModel = this.model & 0x0F;
		const extModel = (this.model >>> 4) & 0x0F;
		const baseFamily = this.family < 15 ? this.family & 0x0F : 0x0F;
		const extFamily = this.family >= 15 ? (this.family - 15) & 0xFF : 0;
		return (
			(stepping | (baseModel << 4) | (baseFamily << 8) | (extModel << 16) | (extFamily << 20)) >>> 0
		);
	}

	query(leaf: number, subleaf = 0): CpuIdResult {
		const fn = leaf >>> 0;
		const sub = subleaf >>> 0;

		// Hypervisor range 0x40000000..0x400000FF (Hyper-V 0x40000000..0x4000000A + vibeOS 0x40000099)
		if (fn >= 0x40000000 && fn <= 0x400000FF) {
			if (this.onHyperVCpuid) {
				const delegated = this.onHyperVCpuid(fn, sub);
				if (delegated !== null) {
					return {
						eax: delegated.eax >>> 0,
						ebx: delegated.ebx >>> 0,
						ecx: delegated.ecx >>> 0,
						edx: delegated.edx >>> 0,
					};
				}
			}
			return { eax: 0, ebx: 0, ecx: 0, edx: 0 };
		}

		switch (fn) {
			case 0x00000000:
				return {
					eax: this.maxBasicLeaf,
					ebx: this.vendorEbx,
					ecx: this.vendorEcx,
					edx: this.vendorEdx,
				};

			case 0x00000001: {
				const apicId = this.currentApicId() & 0xFF;
				const maxLogicalIds = Math.min(255, nextPow2(this.cpuCount));
				const ebx = ((apicId << 24) | (maxLogicalIds << 16) | (8 << 8)) >>> 0;

				let ecx =
					CPUID_1_ECX_SSE3 |
					CPUID_1_ECX_PCLMULQDQ |
					CPUID_1_ECX_SSSE3 |
					CPUID_1_ECX_FMA |
					CPUID_1_ECX_CX16 |
					CPUID_1_ECX_PCID |
					CPUID_1_ECX_SSE4_1 |
					CPUID_1_ECX_SSE4_2 |
					CPUID_1_ECX_MOVBE |
					CPUID_1_ECX_POPCNT |
					CPUID_1_ECX_AES |
					CPUID_1_ECX_XSAVE |
					CPUID_1_ECX_AVX |
					CPUID_1_ECX_F16C |
					CPUID_1_ECX_RDRAND;

				if (this.x2apic) {
					ecx |= CPUID_1_ECX_X2APIC;
				}
				if (this.tscDeadline) {
					ecx |= CPUID_1_ECX_TSC_DEADLINE;
				}

				if (this.currentOsxsave()) {
					ecx |= CPUID_1_ECX_OSXSAVE;
				}
				if (this.hypervisorPresent) {
					ecx |= CPUID_1_ECX_HYPERVISOR;
				}

				const edx =
					(CPUID_1_EDX_FPU |
						CPUID_1_EDX_VME |
						CPUID_1_EDX_DE |
						CPUID_1_EDX_PSE |
						CPUID_1_EDX_TSC |
						CPUID_1_EDX_MSR |
						CPUID_1_EDX_PAE |
						CPUID_1_EDX_MCE |
						CPUID_1_EDX_CX8 |
						CPUID_1_EDX_APIC |
						CPUID_1_EDX_SEP |
						CPUID_1_EDX_MTRR |
						CPUID_1_EDX_PGE |
						CPUID_1_EDX_MCA |
						CPUID_1_EDX_CMOV |
						CPUID_1_EDX_PAT |
						CPUID_1_EDX_PSE36 |
						CPUID_1_EDX_CLFSH |
						CPUID_1_EDX_MMX |
						CPUID_1_EDX_FXSR |
						CPUID_1_EDX_SSE |
						CPUID_1_EDX_SSE2 |
						CPUID_1_EDX_HTT) >>>
					0;

				return {
					eax: this.computeSignatureEax(),
					ebx,
					ecx: ecx >>> 0,
					edx,
				};
			}

			case 0x00000002:
				// 0x01 in low byte of EAX = 1 query; 0xFF in EBX indicates leaf 0x04 has cache details.
				return {
					eax: 0x76036301,
					ebx: 0x00F0B5FF,
					ecx: 0x00000000,
					edx: 0x00C30000,
				};

			case 0x00000004:
				return this.queryCacheLeaf(sub);

			case 0x00000006:
				// EAX bit 2 = ARAT (Always Running APIC Timer)
				return {
					eax: 0x00000004,
					ebx: 0,
					ecx: 0,
					edx: 0,
				};

			case 0x00000007:
				if (sub !== 0) {
					return { eax: 0, ebx: 0, ecx: 0, edx: 0 };
				}
				return {
					eax: 0,
					ebx:
						(CPUID_7_EBX_FSGSBASE |
							CPUID_7_EBX_TSC_ADJUST |
							CPUID_7_EBX_BMI1 |
							CPUID_7_EBX_AVX2 |
							CPUID_7_EBX_SMEP |
							CPUID_7_EBX_BMI2 |
							CPUID_7_EBX_ERMS |
							CPUID_7_EBX_INVPCID |
							CPUID_7_EBX_RDSEED |
							CPUID_7_EBX_ADX |
							CPUID_7_EBX_SMAP |
							CPUID_7_EBX_CLFLUSHOPT |
							CPUID_7_EBX_SHA) >>>
						0,
					ecx: CPUID_7_ECX_RDPID >>> 0,
					edx:
						(CPUID_7_EDX_IBRS_IBPB |
							CPUID_7_EDX_STIBP |
							CPUID_7_EDX_ARCH_CAPABILITIES |
							CPUID_7_EDX_SSBD) >>>
						0,
				};

			case 0x0000000B:
			case 0x0000001F:
				return this.queryTopologyLeaf(sub);

			case 0x0000000D:
				return this.queryXsaveLeaf(sub);

			case 0x00000015:
				return {
					eax: this.tscDenominator,
					ebx: this.tscNumerator,
					ecx: this.crystalHz,
					edx: 0,
				};

			case 0x00000016:
				return {
					eax: this.baseMhz,
					ebx: this.maxMhz,
					ecx: this.busMhz,
					edx: 0,
				};

			case 0x80000000:
				return {
					eax: MAX_EXTENDED_LEAF,
					ebx: 0,
					ecx: 0,
					edx: 0,
				};

			case 0x80000001:
				return {
					eax: 0,
					ebx: 0,
					ecx: (CPUID_EXT1_ECX_LAHF_LM | CPUID_EXT1_ECX_LZCNT | CPUID_EXT1_ECX_PREFETCHW) >>> 0,
					edx:
						(CPUID_EXT1_EDX_SYSCALL |
							CPUID_EXT1_EDX_NX |
							CPUID_EXT1_EDX_PDPE1GB |
							CPUID_EXT1_EDX_RDTSCP |
							CPUID_EXT1_EDX_LM) >>>
						0,
				};

			case 0x80000002:
				return {
					eax: this.brandWords[0],
					ebx: this.brandWords[1],
					ecx: this.brandWords[2],
					edx: this.brandWords[3],
				};

			case 0x80000003:
				return {
					eax: this.brandWords[4],
					ebx: this.brandWords[5],
					ecx: this.brandWords[6],
					edx: this.brandWords[7],
				};

			case 0x80000004:
				return {
					eax: this.brandWords[8],
					ebx: this.brandWords[9],
					ecx: this.brandWords[10],
					edx: this.brandWords[11],
				};

			case 0x80000006:
				// 256 KiB L2, 4-way associativity (encoding 0x4), 64-byte cache line
				return {
					eax: 0,
					ebx: 0,
					ecx: ((256 << 16) | (0x4 << 12) | 64) >>> 0,
					edx: 0,
				};

			case 0x80000007:
				// EDX bit 8 = Invariant TSC
				return {
					eax: 0,
					ebx: 0,
					ecx: 0,
					edx: 0x00000100,
				};

			case 0x80000008:
				return {
					eax: ((this.physAddrBits & 0xFF) | ((this.virtAddrBits & 0xFF) << 8)) >>> 0,
					ebx: 0,
					ecx: (this.cpuCount - 1) & 0xFF,
					edx: 0,
				};

			default:
				return { eax: 0, ebx: 0, ecx: 0, edx: 0 };
		}
	}

	private queryCacheLeaf(subleaf: number): CpuIdResult {
		const maxCoresField = (nextPow2(this.coresPerPackage) - 1) & 0x3F;
		const smtShareField = (nextPow2(this.threadsPerCore) - 1) & 0xFFF;
		const pkgShareField = (nextPow2(this.cpuCount) - 1) & 0xFFF;

		switch (subleaf) {
			case 0:
				// L1D: 32 KiB, 8-way, 64B line, 64 sets
				return {
					eax: (1 | (1 << 5) | (1 << 8) | (smtShareField << 14) | (maxCoresField << 26)) >>> 0,
					ebx: (63 | (0 << 12) | (7 << 22)) >>> 0,
					ecx: 63,
					edx: 0,
				};

			case 1:
				// L1I: 32 KiB, 8-way, 64B line, 64 sets
				return {
					eax: (2 | (1 << 5) | (1 << 8) | (smtShareField << 14) | (maxCoresField << 26)) >>> 0,
					ebx: (63 | (0 << 12) | (7 << 22)) >>> 0,
					ecx: 63,
					edx: 0,
				};

			case 2:
				// L2 Unified: 256 KiB, 4-way, 64B line, 1024 sets
				return {
					eax: (3 | (2 << 5) | (1 << 8) | (smtShareField << 14) | (maxCoresField << 26)) >>> 0,
					ebx: (63 | (0 << 12) | (3 << 22)) >>> 0,
					ecx: 1023,
					edx: 0,
				};

			case 3:
				// L3 Unified: 16 MiB, 16-way, 64B line, 16384 sets, shared across package, inclusive
				return {
					eax: (3 | (3 << 5) | (1 << 8) | (pkgShareField << 14) | (maxCoresField << 26)) >>> 0,
					ebx: (63 | (0 << 12) | (15 << 22)) >>> 0,
					ecx: 16383,
					edx: 0x00000006,
				};

			default:
				return { eax: 0, ebx: 0, ecx: 0, edx: 0 };
		}
	}

	private queryTopologyLeaf(subleaf: number): CpuIdResult {
		const apicId = this.currentApicId();
		const smtShift = ceilLog2(this.threadsPerCore);
		const coreShift = ceilLog2(this.cpuCount);

		if (subleaf === 0) {
			return {
				eax: smtShift & 0x1F,
				ebx: this.threadsPerCore & 0xFFFF,
				ecx: (1 << 8) | 0,
				edx: apicId,
			};
		}

		if (subleaf === 1) {
			return {
				eax: coreShift & 0x1F,
				ebx: this.cpuCount & 0xFFFF,
				ecx: (2 << 8) | 1,
				edx: apicId,
			};
		}

		return {
			eax: 0,
			ebx: 0,
			ecx: subleaf & 0xFF,
			edx: apicId,
		};
	}

	private queryXsaveLeaf(subleaf: number): CpuIdResult {
		const xcr0 = this.currentXcr0();
		const xss = this.currentXss();

		switch (subleaf) {
			case 0:
				return {
					eax: Number(XCR0_SUPPORTED_MASK) >>> 0,
					ebx: this.computeXsaveSize(xcr0),
					ecx: XSAVE_MAX_SIZE,
					edx: 0,
				};

			case 1:
				// EAX: bit 0 XSAVEOPT, bit 1 XSAVEC, bit 2 XGETBV(ECX=1), bit 3 XSAVES/XRSTORS
				return {
					eax: 0x0000000F,
					ebx: this.computeXsaveSize(xcr0 | xss),
					ecx: 0,
					edx: 0,
				};

			case 2:
				// YMM_Hi128 component: 256 bytes at offset 576
				return {
					eax: XSAVE_YMM_HI_SIZE,
					ebx: XSAVE_YMM_HI_OFFSET,
					ecx: 0,
					edx: 0,
				};

			default:
				return { eax: 0, ebx: 0, ecx: 0, edx: 0 };
		}
	}
}
