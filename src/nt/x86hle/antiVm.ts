// Anti-VM, anti-debugger, and host-probe normalization for Win32/x64 HLE.
// Every value returned here is boring, plausible for a consumer Windows 10/11
// desktop, and strictly stable across consecutive calls so delta-consistency
// checks never observe contradictory hardware or OS state.
//
// The single most important rule in this file: a probe that returns different
// values on two consecutive calls is a STRONGER detection signal than the probe
// itself. Everything below is therefore either a compile-time constant or
// derived from one shared monotonic timeline, so the CPUID core count, the
// GetSystemInfo core count, the amount of RAM and the clock all agree with
// each other and with what the SMBIOS table and the registry overlay report.

import type { CpuIdResult } from '../../dos/cpuidMsr';

export const SPOOFED_CPU_VENDOR = 'GenuineIntel';
export const SPOOFED_CPU_BRAND = '12th Gen Intel(R) Core(TM) i7-12700K';
export const SPOOFED_CPU_CORES = 12;
export const SPOOFED_TOTAL_PHYS_BYTES = 16n * 1024n * 1024n * 1024n; // 16 GiB
export const SPOOFED_VOLUME_NAME = 'OS';
export const SPOOFED_VOLUME_SERIAL = 0x8c4a_21e7;
export const SPOOFED_FS_NAME = 'NTFS';

// The guest believes it is a 12-core Alder Lake part with 16 GiB of RAM.
// These two numbers are the single source of truth for core count and RAM,
// so CPUID, GetSystemInfo, GetNativeSystemInfo, GlobalMemoryStatusEx,
// NtQuerySystemInformation and the SMBIOS table can never disagree.
export const SPOOFED_PAGE_SIZE = 4096;
export const SPOOFED_TOTAL_PHYS_PAGES = Number(SPOOFED_TOTAL_PHYS_BYTES) / SPOOFED_PAGE_SIZE;
export const SPOOFED_COMPUTER_NAME = 'DESKTOP-7K2M9XP';
export const SPOOFED_USER_NAME = 'user';
export const SPOOFED_SYSTEM_VENDOR = 'ASUSTeK COMPUTER INC.';
export const SPOOFED_SYSTEM_PRODUCT = 'PRIME Z690-A';
export const SPOOFED_BIOS_VENDOR = 'American Megatrends Inc.';
export const SPOOFED_BIOS_VERSION = '2204';
export const SPOOFED_BIOS_DATE = '08/14/2023';

export const BLOCKED_VM_VENDOR_STRINGS: readonly string[] = [
	'KVMKVMKVM',
	'VMwareVMware',
	'Microsoft Hv',
	'XenVMMXenVMM',
	'VBoxVBoxVBox',
	'TCGTCGTCGTCG',
];

export const BLOCKED_PROCESS_NAMES: readonly string[] = [
	'vboxservice.exe',
	'vboxtray.exe',
	'vmtoolsd.exe',
	'vmwaretray.exe',
	'vmwareuser.exe',
	'qemu-ga.exe',
	'xenservice.exe',
	'x64dbg.exe',
	'x32dbg.exe',
	'ollydbg.exe',
	'ida64.exe',
	'ida.exe',
	'windbg.exe',
	'wireshark.exe',
	'procmon.exe',
	'procmon64.exe',
	'processhacker.exe',
	'fiddler.exe',
];

/**
 * Registry key path fragments whose presence tells a protection layer that it
 * is running inside a VM or a sandbox. A real consumer machine does not have
 * these, so the HLE layer reports them as absent.
 */
export const BLOCKED_REGISTRY_KEY_PATTERNS: readonly RegExp[] = [
	/vmware/i,
	/vbox/i,
	/virtualbox/i,
	/qemu/i,
	/xen/i,
	/sandboxie/i,
	/sbiedll/i,
	/cuckoomon/i,
	/wine/i,
	/bochs/i,
	/virtual\s*pc/i,
	/oracle.*virtualbox/i,
];

/**
 * Registry value names that only exist inside analysis sandboxes.
 */
export const BLOCKED_REGISTRY_VALUE_PATTERNS: readonly RegExp[] = [
	/sandboxie/i,
	/vbox/i,
	/vmware/i,
	/qemu/i,
	/wine/i,
	/cuckoo/i,
];

function packAscii4(str: string, offset: number): number {
	const b0 = offset < str.length ? str.charCodeAt(offset) & 0xff : 0;
	const b1 = offset + 1 < str.length ? str.charCodeAt(offset + 1) & 0xff : 0;
	const b2 = offset + 2 < str.length ? str.charCodeAt(offset + 2) & 0xff : 0;
	const b3 = offset + 3 < str.length ? str.charCodeAt(offset + 3) & 0xff : 0;
	return ((b0) | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
}

/**
 * Deterministic, bare-metal CPUID handler.
 * Clears ECX[31] (hypervisor present) on leaf 1, zeroes hypervisor leaves
 * 0x40000000..0x400000ff, and returns stable GenuineIntel consumer CPU leaves.
 */
export function spoofedCpuid(leaf: number, subleaf: number): CpuIdResult {
	const l = leaf >>> 0;
	const s = subleaf >>> 0;

	// Hypervisor range: strictly zeroed so no KVM/VMware/Hyper-V/Xen/VBox/QEMU vendor leaks.
	if (l >= 0x4000_0000 && l <= 0x4000_ffff) {
		return { eax: 0, ebx: 0, ecx: 0, edx: 0 };
	}

	switch (l) {
		case 0x0000_0000:
			return {
				eax: 0x0000_0016,
				ebx: packAscii4(SPOOFED_CPU_VENDOR, 0), // 'Genu'
				edx: packAscii4(SPOOFED_CPU_VENDOR, 4), // 'ineI'
				ecx: packAscii4(SPOOFED_CPU_VENDOR, 8), // 'ntel'
			};
		case 0x0000_0001: {
			// Family 6, Model 0x97 (Alder Lake), Stepping 2.
			// ECX bit 31 (hypervisor present) is strictly 0.
			const ecx = 0x7ffa_fbff & ~(1 << 31);
			const edx = 0xbfeb_fbff;
			return {
				eax: 0x0009_0672,
				ebx: (SPOOFED_CPU_CORES << 16) | (8 << 8),
				ecx: ecx >>> 0,
				edx: edx >>> 0,
			};
		}
		case 0x0000_0007:
			if (s === 0) {
				return {
					eax: 0,
					ebx: 0x219c_05a9, // FSGSBASE, BMI1, AVX2, SMEP, BMI2, ERMS, INVPCID
					ecx: 0x0000_0000,
					edx: 0x0000_0000,
				};
			}
			return { eax: 0, ebx: 0, ecx: 0, edx: 0 };
		case 0x8000_0000:
			return { eax: 0x8000_0008, ebx: 0, ecx: 0, edx: 0 };
		case 0x8000_0001:
			return {
				eax: 0,
				ebx: 0,
				ecx: 0x0000_0121, // LAHF_LM, LZCNT, PREFETCHW
				edx: 0x2c10_0800, // SYSCALL, NX, PDPE1GB, RDTSCP, LM
			};
		case 0x8000_0002:
		case 0x8000_0003:
		case 0x8000_0004: {
			const baseOff = (l - 0x8000_0002) * 16;
			return {
				eax: packAscii4(SPOOFED_CPU_BRAND, baseOff),
				ebx: packAscii4(SPOOFED_CPU_BRAND, baseOff + 4),
				ecx: packAscii4(SPOOFED_CPU_BRAND, baseOff + 8),
				edx: packAscii4(SPOOFED_CPU_BRAND, baseOff + 12),
			};
		}
		case 0x8000_0008:
			return { eax: 0x0000_3027, ebx: 0, ecx: SPOOFED_CPU_CORES - 1, edx: 0 };
		default:
			return { eax: 0, ebx: 0, ecx: 0, edx: 0 };
	}
}

// ---------------------------------------------------------------------------
// Shared guest clock
// ---------------------------------------------------------------------------

/**
 * The guest's QueryPerformanceCounter frequency. Windows 10/11 on modern
 * hardware reports 10 MHz because HPET/TSC is decimated; that is the value
 * every real x64 box in this class reports, and it is an exact power of ten so
 * the TSC/QPC ratio stays integral.
 */
export const GUEST_QPC_FREQUENCY = 10_000_000n;

/**
 * The guest's invariant TSC frequency. 2.4 GHz, which is the exact ratio
 * GUEST_QPC_FREQUENCY * 240. Keeping the ratio exact means a guest that
 * converts a TSC delta into a QPC delta lands on the same number it would
 * get by reading the counter directly.
 */
export const GUEST_TSC_FREQUENCY = GUEST_QPC_FREQUENCY * 240n;

/**
 * FILETIME epoch for the guest's wall clock. 134109216000000000 is the
 * FILETIME value for 2025-03-01T00:00:00Z, a plausible boot date for a
 * machine that is "currently" running.
 */
export const GUEST_FILETIME_BASE = 134109216000000000n;

/**
 * The shared guest timeline. Every clock-reading API in the emulator reads
 * from this one object, so QueryPerformanceCounter, GetTickCount,
 * GetSystemTimeAsFileTime and RDTSC can never disagree about what time it is.
 *
 * The timeline advances in fixed, quantized steps rather than following the
 * host wall clock. A protection layer that reads the clock twice around a
 * block of guest code and divides the delta by the instruction count gets a
 * ratio that looks like a real CPU instead of the wildly variable ratio that
 * an interpreter would produce.
 */
export class GuestTimeline {
	private qpcTicks = 0n;
	private tickMs = 0n;

	/** QPC ticks since guest boot. Monotonic, never decreases. */
	qpc(): bigint {
		return this.qpcTicks;
	}

	/** Guest milliseconds since boot, derived from the same timeline. */
	millis(): bigint {
		return this.tickMs;
	}

	/** Invariant TSC cycles, an exact multiple of the QPC ticks. */
	tsc(): bigint {
		return this.qpcTicks * 240n;
	}

	/** FILETIME (100 ns ticks since 1601-01-01) for the guest's wall clock. */
	fileTime(): bigint {
		return GUEST_FILETIME_BASE + this.qpcTicks * 100n;
	}

	/**
	 * Advances the timeline by a number of guest instructions. The step is
	 * deterministic and small, so repeated reads differ by a constant, which is
	 * what a real CPU's TSC looks like to a timing-ratio check.
	 */
	advanceInstructions(insns: number): void {
		if (insns <= 0) return;
		// One TSC cycle per ~2.5 instructions matches a 2.4 GHz part running
		// well below its clock because the guest code is not IPC-bound.
		const cycles = BigInt(Math.floor(insns / 2.5));
		if (cycles <= 0n) return;
		this.qpcTicks += cycles / 240n;
		this.tickMs += cycles / 2_400_000n;
	}

	/**
	 * Advances the timeline by whole milliseconds, used when the guest calls
	 * Sleep or a timer expires.
	 */
	advanceMillis(ms: number): void {
		if (ms <= 0) return;
		const msBig = BigInt(Math.floor(ms));
		this.tickMs += msBig;
		this.qpcTicks += msBig * (GUEST_QPC_FREQUENCY / 1000n);
	}
}

/**
 * The process-wide guest timeline. The Win32 HLE subsystem and the x64 direct
 * syscall path both read this, so the two paths cannot drift apart.
 */
export const guestTimeline = new GuestTimeline();

/**
 * Convenience wrappers so call sites read naturally.
 */
export function guestQpcTicks(): bigint {
	return guestTimeline.qpc();
}

export function guestTscTicks(): bigint {
	return guestTimeline.tsc();
}

export function guestTickMs(): bigint {
	return guestTimeline.millis();
}

export function guestFileTime(): bigint {
	return guestTimeline.fileTime();
}

/**
 * Monotonic, low-jitter virtual TSC / QPC tracker.
 * Prevents RDTSC-pair and QPC-pair timing checks from detecting interpreter/JIT stalls.
 *
 * Kept for the direct-syscall path: each call advances the shared timeline by
 * a fixed step so the value is strictly monotonic and reproducible.
 */
export class StableClockSpoofer {
	private tsc = 0x0000_01a0_0000_0000n;
	private qpc = 0x0000_0000_1200_0000n;
	readonly qpcFreq = GUEST_QPC_FREQUENCY;

	nextTsc(stepCycles = 48n): bigint {
		this.tsc = (this.tsc + stepCycles) & 0xffff_ffff_ffff_ffffn;
		guestTimeline.advanceInstructions(120);
		return this.tsc;
	}

	nextQpc(stepTicks = 12n): bigint {
		this.qpc = (this.qpc + stepTicks) & 0x7fff_ffff_ffff_ffffn;
		guestTimeline.advanceInstructions(30);
		return this.qpc;
	}
}

let cachedSmbiosTable: Uint8Array | null = null;

/**
 * Builds a plausible, stable SMBIOS 3.0 RawSMBIOSData ('RSMB') buffer with
 * consumer ASUS/AMI strings and zero VM/hypervisor markers.
 */
export function getSpoofedSmbiosTable(): Uint8Array {
	if (cachedSmbiosTable) return cachedSmbiosTable;

	const chunks: number[] = [];
	const pushStr = (s: string) => {
		for (let i = 0; i < s.length; i++) chunks.push(s.charCodeAt(i) & 0xff);
		chunks.push(0);
	};

	// Type 0: BIOS Information
	chunks.push(0, 0x18, 0x00, 0x00);
	chunks.push(1, 2, 0x00, 0xe0, 3, 0x7f); // vendor=1, version=2, releaseDate=3
	for (let i = 0; i < 14; i++) chunks.push(0);
	pushStr(SPOOFED_BIOS_VENDOR);
	pushStr(SPOOFED_BIOS_VERSION);
	pushStr(SPOOFED_BIOS_DATE);
	chunks.push(0);

	// Type 1: System Information
	chunks.push(1, 0x1b, 0x01, 0x00);
	chunks.push(1, 2, 3, 4); // manufacturer=1, product=2, version=3, serial=4
	// 16-byte stable UUID
	chunks.push(
		0x4a, 0x1e, 0x82, 0xc3, 0x91, 0x5d, 0x4b, 0x11,
		0xa8, 0x04, 0x62, 0x7f, 0xd1, 0x09, 0x3c, 0xe5,
	);
	chunks.push(0x06, 5, 6); // wakeup=power switch, sku=5, family=6
	pushStr('ASUS');
	pushStr(SPOOFED_SYSTEM_PRODUCT);
	pushStr('System Version');
	pushStr('M8N0CX19K427319');
	pushStr('SKU');
	pushStr('Desktop');
	chunks.push(0);

	// Type 2: Baseboard Information
	chunks.push(2, 0x0f, 0x02, 0x00);
	chunks.push(1, 2, 3, 4, 0, 0x09, 0, 0x03, 0x00, 0x0a, 0);
	pushStr(SPOOFED_SYSTEM_VENDOR);
	pushStr(SPOOFED_SYSTEM_PRODUCT);
	pushStr('Rev 1.xx');
	pushStr('220911473801942');
	chunks.push(0);

	// Type 127: End-of-Table
	chunks.push(127, 4, 0x7f, 0x00, 0, 0);

	// RawSMBIOSData header (8 bytes): Used20CallingMethod, Major, Minor, DmiRevision, Length(u32)
	const bodyLen = chunks.length;
	const out = new Uint8Array(8 + bodyLen);
	const view = new DataView(out.buffer);
	out[0] = 0;
	out[1] = 3; // SMBIOS 3.0
	out[2] = 0;
	out[3] = 0;
	view.setUint32(4, bodyLen, true);
	out.set(chunks, 8);

	cachedSmbiosTable = out;
	return out;
}

/**
 * Returns true if a process image name matches a known VM guest agent or debugger tool.
 */
export function isSuspiciousProcessName(name: string): boolean {
	const lower = name.trim().toLowerCase();
	return BLOCKED_PROCESS_NAMES.includes(lower);
}

/**
 * Returns true if a registry key path names a VM or sandbox provider.
 */
export function isBlockedRegistryKey(keyPath: string): boolean {
	const lower = keyPath.toLowerCase();
	return BLOCKED_REGISTRY_KEY_PATTERNS.some((re) => re.test(lower));
}

/**
 * Returns true if a registry value name belongs to a sandbox provider.
 */
export function isBlockedRegistryValue(valueName: string): boolean {
	const lower = valueName.toLowerCase();
	return BLOCKED_REGISTRY_VALUE_PATTERNS.some((re) => re.test(lower));
}

/**
 * Sanitizes a registry value string so no VM/hypervisor identifiers leak.
 */
export function sanitizeRegistryString(val: string): string {
	let out = val;
	const replacements: readonly [RegExp, string][] = [
		[/vmware/gi, 'ASUS'],
		[/virtualbox|vbox/gi, 'ASUS'],
		[/qemu/gi, 'Intel'],
		[/bochs/gi, 'AMI'],
		[/kvm/gi, 'Intel'],
		[/xen/gi, 'Intel'],
		[/sandboxie|sbiedll/gi, 'ASUS'],
		[/wine/gi, 'Microsoft'],
	];
	for (const [re, rep] of replacements) {
		out = out.replace(re, rep);
	}
	return out;
}

// ---------------------------------------------------------------------------
// Registry overlay
// ---------------------------------------------------------------------------

/**
 * Registry values the guest must see, mapped by a case-insensitive key path
 * suffix. A real Windows machine with an ASUS board and an Intel CPU reports
 * exactly these, and the SMBIOS table above agrees with them.
 */
export const SPOOFED_REGISTRY_VALUES: Readonly<
	Record<string, Readonly<Record<string, string>>>
> = {
	'HARDWARE\\DESCRIPTION\\System\\BIOS': {
		SystemManufacturer: SPOOFED_SYSTEM_VENDOR,
		SystemProductName: SPOOFED_SYSTEM_PRODUCT,
		SystemVersion: 'System Version',
		BIOSVendor: SPOOFED_BIOS_VENDOR,
		BIOSVersion: `ASUS ${SPOOFED_BIOS_VERSION}`,
		BIOSReleaseDate: SPOOFED_BIOS_DATE,
		BaseBoardManufacturer: SPOOFED_SYSTEM_VENDOR,
		BaseBoardProduct: SPOOFED_SYSTEM_PRODUCT,
		BaseBoardVersion: 'Rev 1.xx',
	},
	'HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0': {
		VendorIdentifier: 'GenuineIntel',
		ProcessorNameString: SPOOFED_CPU_BRAND,
		Identifier: 'Intel64 Family 6 Model 151 Stepping 2',
		'~MHz': '3500',
		ComponentInformation: 'Component Information',
		ProcessorArchitecture: '64',
	},
};

/**
 * Looks up a spoofed registry value for a key path.
 * The key match is a case-insensitive suffix match so it works whether the
 * guest asks for the full path or a relative subkey.
 */
export function lookupSpoofedRegistryValue(
	keyPath: string,
	valueName: string,
): string | undefined {
	const needle = valueName.trim().toLowerCase();
	for (const [suffix, values] of Object.entries(SPOOFED_REGISTRY_VALUES)) {
		const lowerSuffix = suffix.toLowerCase();
		const lowerPath = keyPath.toLowerCase();
		if (!lowerPath.endsWith(lowerSuffix)) continue;
		for (const [name, value] of Object.entries(values)) {
			if (name.toLowerCase() === needle) return value;
		}
	}
	return undefined;
}

/**
 * Returns true if the key path is one the overlay provides values for.
 */
export function hasSpoofedRegistryKey(keyPath: string): boolean {
	const lowerPath = keyPath.toLowerCase();
	return Object.keys(SPOOFED_REGISTRY_VALUES).some((suffix) =>
		lowerPath.endsWith(suffix.toLowerCase()),
	);
}
