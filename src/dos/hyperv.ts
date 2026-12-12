// Stealth Hyper-V TLFS enlightenments (CPUID 0x40000000..0x40000005, Hyper-V MSRs, and GPU-P capability).
// Standard CPUID leaves (0, 1, 0x80000002..0x80000004) remain clean real Intel hardware strings
// so ordinary hardware probes see a standard PC with no hypervisor-present giveaway.

export const HV_CPUID_VENDOR_AND_MAX_FUNCTIONS = 0x40000000;
export const HV_CPUID_INTERFACE = 0x40000001;
export const HV_CPUID_VERSION = 0x40000002;
export const HV_CPUID_FEATURES = 0x40000003;
export const HV_CPUID_ENLIGHTMENT_INFO = 0x40000004;
export const HV_CPUID_IMPLEMENT_LIMITS = 0x40000005;

// "Microsoft Hv" in little-endian EBX, ECX, EDX
export const HV_VENDOR_EBX = 0x7263694D; // "Micr"
export const HV_VENDOR_ECX = 0x666F736F; // "osof"
export const HV_VENDOR_EDX = 0x76482074; // "t Hv"

// "Hv#1" interface signature
export const HV_INTERFACE_EAX = 0x31237648;

// Hypervisor version: build 2600, major 10 minor 0
export const HV_VERSION_BUILD = 2600;
export const HV_VERSION_MAJOR_MINOR = 0x000A0000;

// Leaf 0x40000003 EAX partition privilege flags (Hyper-V TLFS)
export const HV_PRIV_VP_RUNTIME = 1 << 0;
export const HV_PRIV_TIME_REF_COUNT = 1 << 1;
export const HV_PRIV_SYNIC = 1 << 2;
export const HV_PRIV_SYNTHETIC_TIMERS = 1 << 3;
export const HV_PRIV_APIC_ACCESS = 1 << 4;
export const HV_PRIV_HYPERCALL = 1 << 5;
export const HV_PRIV_VP_INDEX = 1 << 6;
export const HV_PRIV_REFERENCE_TSC = 1 << 9;
export const HV_PRIV_ACCESS_FREQUENCY_REGS = 1 << 11;

// Leaf 0x40000003 EDX misc feature flags + GPU-P paravirt capability
export const HV_MISC_GUEST_IDLE = 1 << 5;
export const HV_MISC_FREQUENCY_REGS_AVAILABLE = 1 << 8;
export const HV_MISC_DIRECT_SYNTHETIC_TIMERS = 1 << 19;
export const HV_MISC_GPUP_PARAVIRT = 1 << 24;

// Leaf 0x40000004 EAX enlightenment recommendations
export const HV_REC_APIC_ACCESS_MSRS = 1 << 3;
export const HV_REC_RELAXED_TIMING = 1 << 5;
export const HV_REC_EX_PROCESSOR_MASKS = 1 << 11;
export const HV_REC_NO_NONARCH_CORE_SHARING = 1 << 18;
export const HV_REC_SPINLOCK_RETRIES = 0x00000FFF;

export const DEFAULT_HV_TSC_FREQ_HZ = 3_000_000_000n;
export const DEFAULT_HV_APIC_FREQ_HZ = 100_000_000n;

// Hyper-V synthetic MSRs
export const HV_X64_MSR_GUEST_OS_ID = 0x40000000;
export const HV_X64_MSR_HYPERCALL = 0x40000001;
export const HV_X64_MSR_VP_INDEX = 0x40000002;
export const HV_X64_MSR_TIME_REF_COUNT = 0x40000020;
export const HV_X64_MSR_REFERENCE_TSC = 0x40000021;
export const HV_X64_MSR_TSC_FREQUENCY = 0x40000022;
export const HV_X64_MSR_APIC_FREQUENCY = 0x40000023;
export const HV_X64_MSR_EOI = 0x40000070;
export const HV_X64_MSR_ICR = 0x40000071;
export const HV_X64_MSR_TPR = 0x40000072;
export const HV_X64_MSR_APIC_ASSIST_PAGE = 0x40000073;
export const HV_X64_MSR_STIMER0_CONFIG = 0x400000B0;
export const HV_X64_MSR_STIMER0_COUNT = 0x400000B1;
export const HV_X64_MSR_STIMER1_CONFIG = 0x400000B2;
export const HV_X64_MSR_STIMER1_COUNT = 0x400000B3;
export const HV_X64_MSR_STIMER2_CONFIG = 0x400000B4;
export const HV_X64_MSR_STIMER2_COUNT = 0x400000B5;
export const HV_X64_MSR_STIMER3_CONFIG = 0x400000B6;
export const HV_X64_MSR_STIMER3_COUNT = 0x400000B7;

export interface HyperVCpuidResult {
	eax: number;
	ebx: number;
	ecx: number;
	edx: number;
}

export interface HyperVMsrValue {
	lo: number;
	hi: number;
}

export interface HyperVEnlightenmentsOptions {
	maxVcpus?: number;
	maxLogicalProcessors?: number;
	gpuParavirt?: boolean;
	tscFreqHz?: number | bigint;
	apicFreqHz?: number | bigint;
	onApicEoi?: () => void;
	onApicIcrWrite?: (lo: number, hi: number) => void;
	onApicTprRead?: () => number;
	onApicTprWrite?: (val: number) => void;
}

export interface HyperVEnlightenmentsState {
	guestOsIdLo: number;
	guestOsIdHi: number;
	hypercallLo: number;
	hypercallHi: number;
	icrLo: number;
	icrHi: number;
	tpr: number;
	eoiCount: number;
	// last partition reference count handed out (100 ns ticks, hex)
	timeRefTicks: string;
}

export class HyperVEnlightenments {
	readonly maxVcpus: number;
	readonly maxLogicalProcessors: number;
	readonly gpuParavirt: boolean;
	readonly tscFreqHz: bigint;
	readonly apicFreqHz: bigint;

	guestOsIdLo = 0;
	guestOsIdHi = 0;
	hypercallLo = 0;
	hypercallHi = 0;
	icrLo = 0;
	icrHi = 0;
	tpr = 0;
	eoiCount = 0;
	readonly stimerConfig: [bigint, bigint, bigint, bigint] = [0n, 0n, 0n, 0n];
	readonly stimerCount: [bigint, bigint, bigint, bigint] = [0n, 0n, 0n, 0n];

	private readonly bootTimeMs: number;
	private lastTimeRefTicks = 0n;
	// added to the wall clock so a restored partition reference counter resumes from the value it
	// had at capture instead of restarting near zero and stalling at +1 per read until it catches up
	private timeRefBaseTicks = 0n;
	private readonly onApicEoi?: () => void;
	private readonly onApicIcrWrite?: (lo: number, hi: number) => void;
	private readonly onApicTprRead?: () => number;
	private readonly onApicTprWrite?: (val: number) => void;

	constructor(options?: HyperVEnlightenmentsOptions) {
		this.maxVcpus = Math.max(1, Math.floor(options?.maxVcpus ?? 8));
		this.maxLogicalProcessors = Math.max(
			this.maxVcpus,
			Math.floor(options?.maxLogicalProcessors ?? this.maxVcpus),
		);
		this.gpuParavirt = options?.gpuParavirt ?? true;
		this.tscFreqHz =
			options?.tscFreqHz !== undefined
				? BigInt(typeof options.tscFreqHz === 'bigint' ? options.tscFreqHz : Math.max(1, Math.floor(options.tscFreqHz)))
				: DEFAULT_HV_TSC_FREQ_HZ;
		this.apicFreqHz =
			options?.apicFreqHz !== undefined
				? BigInt(typeof options.apicFreqHz === 'bigint' ? options.apicFreqHz : Math.max(1, Math.floor(options.apicFreqHz)))
				: DEFAULT_HV_APIC_FREQ_HZ;
		this.onApicEoi = options?.onApicEoi;
		this.onApicIcrWrite = options?.onApicIcrWrite;
		this.onApicTprRead = options?.onApicTprRead;
		this.onApicTprWrite = options?.onApicTprWrite;
		this.bootTimeMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
	}

	reset(): void {
		this.guestOsIdLo = 0;
		this.guestOsIdHi = 0;
		this.hypercallLo = 0;
		this.hypercallHi = 0;
		this.icrLo = 0;
		this.icrHi = 0;
		this.tpr = 0;
		this.eoiCount = 0;
		this.lastTimeRefTicks = 0n;
		this.timeRefBaseTicks = 0n;
		this.stimerConfig.fill(0n);
		this.stimerCount.fill(0n);
	}

	exportState(): HyperVEnlightenmentsState {
		return {
			guestOsIdLo: this.guestOsIdLo >>> 0,
			guestOsIdHi: this.guestOsIdHi >>> 0,
			hypercallLo: this.hypercallLo >>> 0,
			hypercallHi: this.hypercallHi >>> 0,
			icrLo: this.icrLo >>> 0,
			icrHi: this.icrHi >>> 0,
			tpr: this.tpr & 0xFF,
			eoiCount: this.eoiCount,
			timeRefTicks: this.lastTimeRefTicks.toString(16),
		};
	}

	importState(state: HyperVEnlightenmentsState): void {
		this.guestOsIdLo = (state.guestOsIdLo ?? 0) >>> 0;
		this.guestOsIdHi = (state.guestOsIdHi ?? 0) >>> 0;
		this.hypercallLo = (state.hypercallLo ?? 0) >>> 0;
		this.hypercallHi = (state.hypercallHi ?? 0) >>> 0;
		this.icrLo = (state.icrLo ?? 0) >>> 0;
		this.icrHi = (state.icrHi ?? 0) >>> 0;
		this.tpr = (state.tpr ?? 0) & 0xFF;
		this.eoiCount = state.eoiCount ?? 0;
		const saved = BigInt('0x' + (state.timeRefTicks || '0'));
		this.lastTimeRefTicks = saved;
		this.timeRefBaseTicks = saved - this.wallTimeRefTicks();
	}

	private wallTimeRefTicks(): bigint {
		const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
		return BigInt(Math.floor(Math.max(0, nowMs - this.bootTimeMs) * 10_000));
	}

	cpuid(leaf: number): HyperVCpuidResult | null {
		const id = leaf >>> 0;
		switch (id) {
			case HV_CPUID_VENDOR_AND_MAX_FUNCTIONS:
				return {
					eax: HV_CPUID_IMPLEMENT_LIMITS,
					ebx: HV_VENDOR_EBX,
					ecx: HV_VENDOR_ECX,
					edx: HV_VENDOR_EDX,
				};

			case HV_CPUID_INTERFACE:
				return {
					eax: HV_INTERFACE_EAX,
					ebx: 0,
					ecx: 0,
					edx: 0,
				};

			case HV_CPUID_VERSION:
				return {
					eax: HV_VERSION_BUILD,
					ebx: HV_VERSION_MAJOR_MINOR,
					ecx: 0,
					edx: 0,
				};

			case HV_CPUID_FEATURES: {
				const eax =
					(HV_PRIV_VP_RUNTIME |
						HV_PRIV_TIME_REF_COUNT |
						HV_PRIV_SYNIC |
						HV_PRIV_SYNTHETIC_TIMERS |
						HV_PRIV_APIC_ACCESS |
						HV_PRIV_HYPERCALL |
						HV_PRIV_VP_INDEX |
						HV_PRIV_REFERENCE_TSC |
						HV_PRIV_ACCESS_FREQUENCY_REGS) >>>
					0;
				const edx =
					(HV_MISC_GUEST_IDLE |
						HV_MISC_FREQUENCY_REGS_AVAILABLE |
						HV_MISC_DIRECT_SYNTHETIC_TIMERS |
						(this.gpuParavirt ? HV_MISC_GPUP_PARAVIRT : 0)) >>>
					0;
				return { eax, ebx: 0, ecx: 0, edx };
			}

			case HV_CPUID_ENLIGHTMENT_INFO:
				return {
					eax:
						(HV_REC_APIC_ACCESS_MSRS |
							HV_REC_RELAXED_TIMING |
							HV_REC_EX_PROCESSOR_MASKS |
							HV_REC_NO_NONARCH_CORE_SHARING) >>>
						0,
					ebx: HV_REC_SPINLOCK_RETRIES,
					ecx: 0,
					edx: 0,
				};

			case HV_CPUID_IMPLEMENT_LIMITS:
				return {
					eax: this.maxVcpus >>> 0,
					ebx: this.maxLogicalProcessors >>> 0,
					ecx: 0,
					edx: 0,
				};

			default:
				return null;
		}
	}

	// Read monotonic 100ns partition reference counter (10 MHz ticks).
	readTimeRefCount(cycles = 0): HyperVMsrValue {
		const candidate = this.wallTimeRefTicks() + this.timeRefBaseTicks + BigInt(cycles >>> 0);
		if (candidate > this.lastTimeRefTicks) {
			this.lastTimeRefTicks = candidate;
		} else {
			this.lastTimeRefTicks += 1n;
		}
		return {
			lo: Number(this.lastTimeRefTicks & 0xFFFFFFFFn) >>> 0,
			hi: Number((this.lastTimeRefTicks >> 32n) & 0xFFFFFFFFn) >>> 0,
		};
	}

	readMsr(msrId: number, vpIndex: number, cycles = 0): HyperVMsrValue | null {
		switch (msrId >>> 0) {
			case HV_X64_MSR_GUEST_OS_ID:
				return { lo: this.guestOsIdLo, hi: this.guestOsIdHi };

			case HV_X64_MSR_HYPERCALL:
				return { lo: this.hypercallLo, hi: this.hypercallHi };

			case HV_X64_MSR_VP_INDEX:
				return { lo: vpIndex >>> 0, hi: 0 };

			case HV_X64_MSR_TIME_REF_COUNT:
				return this.readTimeRefCount(cycles);

			case HV_X64_MSR_TSC_FREQUENCY:
				return {
					lo: Number(this.tscFreqHz & 0xFFFFFFFFn) >>> 0,
					hi: Number((this.tscFreqHz >> 32n) & 0xFFFFFFFFn) >>> 0,
				};

			case HV_X64_MSR_APIC_FREQUENCY:
				return {
					lo: Number(this.apicFreqHz & 0xFFFFFFFFn) >>> 0,
					hi: Number((this.apicFreqHz >> 32n) & 0xFFFFFFFFn) >>> 0,
				};

			case HV_X64_MSR_EOI:
				return { lo: 0, hi: 0 };

			case HV_X64_MSR_ICR:
				return { lo: this.icrLo, hi: this.icrHi };

			case HV_X64_MSR_TPR: {
				const val = this.onApicTprRead ? this.onApicTprRead() : this.tpr;
				return { lo: val >>> 0, hi: 0 };
			}

			case HV_X64_MSR_STIMER0_CONFIG:
			case HV_X64_MSR_STIMER0_COUNT:
			case HV_X64_MSR_STIMER1_CONFIG:
			case HV_X64_MSR_STIMER1_COUNT:
			case HV_X64_MSR_STIMER2_CONFIG:
			case HV_X64_MSR_STIMER2_COUNT:
			case HV_X64_MSR_STIMER3_CONFIG:
			case HV_X64_MSR_STIMER3_COUNT: {
				const idx = ((msrId >>> 0) - HV_X64_MSR_STIMER0_CONFIG) >>> 1;
				const v = ((msrId & 1) === 0 ? this.stimerConfig[idx] : this.stimerCount[idx]) ?? 0n;
				return {
					lo: Number(v & 0xFFFFFFFFn) >>> 0,
					hi: Number((v >> 32n) & 0xFFFFFFFFn) >>> 0,
				};
			}

			default:
				return null;
		}
	}

	writeMsr(msrId: number, lo: number, hi: number): boolean {
		const low = lo >>> 0;
		const high = hi >>> 0;
		switch (msrId >>> 0) {
			case HV_X64_MSR_GUEST_OS_ID:
				this.guestOsIdLo = low;
				this.guestOsIdHi = high;
				return true;

			case HV_X64_MSR_HYPERCALL:
				this.hypercallLo = low;
				this.hypercallHi = high;
				return true;

			case HV_X64_MSR_VP_INDEX:
			case HV_X64_MSR_TIME_REF_COUNT:
			case HV_X64_MSR_TSC_FREQUENCY:
			case HV_X64_MSR_APIC_FREQUENCY:
				// Read-only synthetic MSRs ignore writes safely.
				return true;

			case HV_X64_MSR_EOI:
				this.eoiCount++;
				this.onApicEoi?.();
				return true;

			case HV_X64_MSR_ICR:
				this.icrLo = low;
				this.icrHi = high;
				this.onApicIcrWrite?.(low, high);
				return true;

			case HV_X64_MSR_TPR:
				this.tpr = low & 0xFF;
				this.onApicTprWrite?.(this.tpr);
				return true;

			case HV_X64_MSR_STIMER0_CONFIG:
			case HV_X64_MSR_STIMER0_COUNT:
			case HV_X64_MSR_STIMER1_CONFIG:
			case HV_X64_MSR_STIMER1_COUNT:
			case HV_X64_MSR_STIMER2_CONFIG:
			case HV_X64_MSR_STIMER2_COUNT:
			case HV_X64_MSR_STIMER3_CONFIG:
			case HV_X64_MSR_STIMER3_COUNT: {
				const idx = ((msrId >>> 0) - HV_X64_MSR_STIMER0_CONFIG) >>> 1;
				const val = (BigInt(high) << 32n) | BigInt(low);
				if ((msrId & 1) === 0) {
					this.stimerConfig[idx] = val;
				} else {
					this.stimerCount[idx] = val;
				}
				return true;
			}

			default:
				return false;
		}
	}
}
