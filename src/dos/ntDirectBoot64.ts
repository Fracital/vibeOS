// Direct boot loader for Windows Vista, 7, 8.1, 10 and 11 (x86 PAE and x64 Long Mode).
// Bypasses bootmgr and winload.exe by resolving BCD boot options, loading and relocating
// PE32/PE32+ kernel and boot-driver images into higher-half virtual memory, binding
// cross-module IAT imports, building 4-level x86-64 page tables, and synthesizing the
// LOADER_PARAMETER_BLOCK and initial CPU state for KiSystemStartup.

export const PAGE_SIZE = 0x1000;
export const LARGE_PAGE_SIZE_2M = 0x200000;

export const KERNEL_VA_BASE_64 = 0xfffff80000000000n;
export const KERNEL_VA_BASE_32 = 0x80400000n;
export const KSEG0_BASE_32 = 0x80000000n;
export const KPCR_VA_64 = 0xfffff80000fff000n;
export const APIC_LOCAL_PHYS = 0xfee00000n;
export const IOAPIC_PHYS = 0xfec00000n;
export const DEFAULT_LFB_PHYS = 0xe0000000n;

// Standard Vista+ core boot modules loaded ahead of registry boot-start drivers.
export const CORE_BOOT_MODULES = [
	'ntoskrnl.exe',
	'hal.dll',
	'kdcom.dll',
	'mcupdate_GenuineIntel.dll',
	'pshed.dll',
	'clfs.sys',
	'ci.dll',
] as const;

// Well-known BCD object GUIDs.
export const BCD_GUID_BOOTMGR = '{9dea862c-5cdd-4e70-acc1-f32b344d4795}';
export const BCD_GUID_CURRENT = '{fa926493-6f1c-4193-a414-58f0b2456d1e}';

// Standard BCD element type IDs (hex strings without 0x prefix).
export const BCD_ELEMENT = {
	ApplicationDevice: 0x11000001,
	ApplicationPath: 0x12000002,
	Description: 0x12000004,
	PreferredLocale: 0x12000005,
	InheritedObjects: 0x14000006,
	OsLoaderOptions: 0x12000030,
	SystemRoot: 0x22000002,
	KernelPath: 0x22000004,
	HalPath: 0x22000005,
	DefaultObject: 0x23000003,
	DisplayOrder: 0x24000001,
	Timeout: 0x25000004,
	NxPolicy: 0x25000020,
	PaePolicy: 0x25000021,
	HypervisorLaunchType: 0x250000f0,
	QuietBoot: 0x26000010,
	NoVga: 0x26000020,
} as const;

// x86-64 page table entry bit masks.
export const PTE_PRESENT = 1n << 0n;
export const PTE_WRITABLE = 1n << 1n;
export const PTE_USER = 1n << 2n;
export const PTE_PWT = 1n << 3n;
export const PTE_PCD = 1n << 4n;
export const PTE_ACCESSED = 1n << 5n;
export const PTE_DIRTY = 1n << 6n;
export const PTE_PS = 1n << 7n;
export const PTE_GLOBAL = 1n << 8n;
export const PTE_NX = 1n << 63n;
export const PTE_ADDR_MASK_4K = 0x000ffffffffff000n;
export const PTE_ADDR_MASK_2M = 0x000fffffffe00000n;

// EFER MSR bits.
export const EFER_SCE = 1n << 0n;
export const EFER_LME = 1n << 8n;
export const EFER_LMA = 1n << 10n;
export const EFER_NXE = 1n << 11n;

// CR0 / CR4 architectural bits for x64 Long Mode entry.
export const CR0_LONG_MODE = 0x80050033n;
export const CR4_LONG_MODE = 0x000006f8n;

// NT TYPE_OF_MEMORY values used in MEMORY_ALLOCATION_DESCRIPTOR.
export const LoaderMemoryType = {
	ExceptionBlock: 0,
	SystemBlock: 1,
	Free: 2,
	Bad: 3,
	LoadedProgram: 4,
	FirmwareTemporary: 5,
	FirmwarePermanent: 6,
	OsloaderHeap: 7,
	OsloaderStack: 8,
	SystemCode: 9,
	HalCode: 10,
	BootDriver: 11,
	ConsoleInDriver: 12,
	ConsoleOutDriver: 13,
	StartupDpcStack: 14,
	StartupKernelStack: 15,
	StartupPanicStack: 16,
	StartupPcrPage: 17,
	StartupPdrPage: 18,
	RegistryData: 19,
	MemoryData: 20,
	NlsData: 21,
	SpecialMemory: 22,
} as const;

// PE base relocation types.
export const IMAGE_REL_BASED_ABSOLUTE = 0;
export const IMAGE_REL_BASED_HIGH = 1;
export const IMAGE_REL_BASED_LOW = 2;
export const IMAGE_REL_BASED_HIGHLOW = 3;
export const IMAGE_REL_BASED_DIR64 = 10;

// PE optional header magic values.
export const PE32_MAGIC = 0x010b;
export const PE32_PLUS_MAGIC = 0x020b;

// Hyper-V enlightenment flags exposed via LOADER_PARAMETER_EXTENSION.
export const HV_ENLIGHTENMENT_USE_HYPERCALL_FOR_ADDRESS_SPACE_SWITCH = 1 << 0;
export const HV_ENLIGHTENMENT_USE_HYPERCALL_FOR_LOCAL_FLUSH = 1 << 1;
export const HV_ENLIGHTENMENT_USE_HYPERCALL_FOR_REMOTE_FLUSH = 1 << 2;
export const HV_ENLIGHTENMENT_USE_APIC_MSRS = 1 << 3;
export const HV_ENLIGHTENMENT_USE_HV_REGISTER_FOR_RESET = 1 << 4;
export const HV_ENLIGHTENMENT_USE_RELAXED_TIMING = 1 << 5;
export const HV_ENLIGHTENMENT_DEFAULT =
	HV_ENLIGHTENMENT_USE_APIC_MSRS | HV_ENLIGHTENMENT_USE_RELAXED_TIMING;

export type KernelArch = 'x64' | 'x86';
export type NxPolicy = 'OptIn' | 'OptOut' | 'AlwaysOff' | 'AlwaysOn';
export type HypervisorLaunchType = 'Off' | 'Auto';
export type WindowsReleasePreset = 'vista' | 'win7' | 'win81' | 'win10' | 'win11';

export type BcdElementValue = Uint8Array | string | number | boolean | string[];

export interface BcdObjectStore {
	[objectGuidOrAlias: string]: Record<string, BcdElementValue>;
}

export interface BcdBootPlan {
	bootmgrGuid: string;
	targetGuid: string;
	description: string;
	systemRoot: string;
	applicationPath: string;
	kernelPath: string;
	halPath: string;
	osLoaderOptions: string;
	nxPolicy: NxPolicy;
	hypervisorLaunchType: HypervisorLaunchType;
	quietBoot: boolean;
	noVga: boolean;
	timeoutSeconds: number;
	arch: KernelArch;
	osMajorVersion: number;
	osMinorVersion: number;
	osBuildNumber: number;
}

export interface PeHeaderSummary {
	arch: KernelArch;
	magic: number;
	machine: number;
	imageBase: bigint;
	entryRva: number;
	sizeOfImage: number;
	sizeOfHeaders: number;
	checkSum: number;
	timeDateStamp: number;
	osMajorVersion: number;
	osMinorVersion: number;
	subsystem: number;
	dataDirectories: Array<{ rva: number; size: number }>;
	sections: Array<{
		name: string;
		virtualSize: number;
		virtualAddress: number;
		rawSize: number;
		rawOffset: number;
		characteristics: number;
	}>;
}

export interface LoadedPeModule {
	name: string;
	fullPath: string;
	arch: KernelArch;
	physBase: number;
	vaBase: bigint;
	preferredBase: bigint;
	sizeOfImage: number;
	entryVa: bigint;
	checkSum: number;
	timeDateStamp: number;
	relocationsApplied: number;
	exportsByName: Map<string, number>;
	exportsByOrdinal: Map<number, number>;
	exportDir: { rva: number; size: number };
	importDir: { rva: number; size: number };
	imports: string[];
	memoryType: number;
	ldrEntryVa: bigint;
	ldrEntryPhys: number;
}

export interface PeLoadOptions {
	name: string;
	fullPath?: string;
	bytes: Uint8Array;
	physBase: number;
	vaBase?: bigint;
	memoryType?: number;
}

export interface ResolvedImportStats {
	resolvedCount: number;
	modulesBound: number;
}

export interface KernelPageRegion {
	vaBase: bigint;
	physBase: bigint;
	size: bigint;
	writable?: boolean;
	executable?: boolean;
	cacheDisable?: boolean;
	writeThrough?: boolean;
	largePage?: boolean;
	global?: boolean;
}

export interface PageTableBuildOptions {
	ramSize: number;
	tablePoolPhys: number;
	tablePoolLimit?: number;
	kernelVaBase?: bigint;
	kernelRegions?: KernelPageRegion[];
	mapKseg0Direct?: boolean;
	mapApicMmio?: boolean;
	apicLocalPhys?: bigint;
	ioapicPhys?: bigint;
	lfbPhys?: bigint;
	lfbSize?: number;
	lfbVa?: bigint;
	useLargePagesForIdentity?: boolean;
}

export interface PageTableBuildResult {
	cr3Phys: number;
	pml4Phys: number;
	pagesAllocated: number;
	nextFreePhys: number;
	identityLimit: bigint;
	apicLocalVa: bigint;
	ioapicVa: bigint;
	lfbVa: bigint;
}

export interface PageWalkResult {
	present: boolean;
	physAddr: bigint;
	pageSize: number;
	writable: boolean;
	executable: boolean;
	nx: boolean;
	cacheDisable: boolean;
	writeThrough: boolean;
	rawPte: bigint;
	pml4Index: number;
	pdptIndex: number;
	pdIndex: number;
	ptIndex: number;
}

export interface E820Entry {
	base: bigint;
	length: bigint;
	// 1 = usable RAM, 2 = reserved, 3 = ACPI reclaimable, 4 = ACPI NVS, 5 = bad memory
	type: number;
}

export interface NlsFilesInput {
	ansiCodePage: Uint8Array;
	oemCodePage: Uint8Array;
	unicodeCaseTable: Uint8Array;
	ansiFileName?: string;
	oemFileName?: string;
	unicodeFileName?: string;
}

export interface BootDriverDescriptor {
	name: string;
	filePath: string;
	registryPath: string;
	module?: LoadedPeModule;
}

export interface GdtDescriptorInfo {
	baseVa: bigint;
	basePhys: number;
	limit: number;
	codeSelector: number;
	dataSelector: number;
	userCode32Selector: number;
	userDataSelector: number;
	userCode64Selector: number;
	tssSelector: number;
}

export interface InitialCpuState64 {
	arch: KernelArch;
	cr0: bigint;
	cr3: bigint;
	cr4: bigint;
	efer: bigint;
	rip: bigint;
	rcx: bigint;
	rsp: bigint;
	rflags: bigint;
	cs: number;
	ds: number;
	es: number;
	fs: number;
	gs: number;
	ss: number;
	gsBase: bigint;
	kernelGsBase: bigint;
	gdt: GdtDescriptorInfo;
	idtBaseVa: bigint;
	idtLimit: number;
}

export interface LpbLayoutOffsets {
	arch: KernelArch;
	ptrSize: number;
	osMajorVersion: number;
	osMinorVersion: number;
	length: number;
	osLoaderSecurityVersion: number;
	loadOrderListHead: number;
	memoryDescriptorListHead: number;
	bootDriverListHead: number;
	earlyLaunchListHead: number | null;
	coreDriverListHead: number | null;
	kernelStack: number;
	prcb: number;
	process: number;
	thread: number;
	registryLength: number;
	registryBase: number;
	configurationRoot: number;
	arcBootDeviceName: number;
	arcHalDeviceName: number;
	ntBootPathName: number;
	ntHalPathName: number;
	loadOptions: number;
	nlsData: number;
	arcDiskInformation: number;
	extension: number;
	totalSize: number;
}

export interface LpbExtensionOffsets {
	size: number;
	majorVersion: number;
	minorVersion: number;
	buildNumber: number;
	loaderPagesSpanned: number;
	acpiRsdp: number;
	acpiTableSize: number;
	hypervisorEnlightenments: number;
	firmwareType: number;
	totalSize: number;
}

export interface BuildLoaderBlockOptions {
	ram: Uint8Array;
	plan: BcdBootPlan;
	modules: LoadedPeModule[];
	e820Map: E820Entry[];
	systemHive: Uint8Array;
	nls: NlsFilesInput;
	cr3Phys: number;
	heapBasePhys: number;
	kernelVaBase?: bigint;
	bootDrivers?: BootDriverDescriptor[];
	arcBootDevice?: string;
	arcHalDevice?: string;
	acpiRsdpPhys?: bigint;
	acpiTableSize?: number;
	hypervisorEnlightenments?: number;
	firmwareType?: 'bios' | 'uefi';
	stackSize?: number;
}

export interface LoaderBlockBuildResult {
	lpbPhys: number;
	lpbVa: bigint;
	extensionPhys: number;
	extensionVa: bigint;
	registryPhys: number;
	registryVa: bigint;
	registryLength: number;
	nlsBlockPhys: number;
	nlsBlockVa: bigint;
	ansiNlsVa: bigint;
	oemNlsVa: bigint;
	unicodeNlsVa: bigint;
	kpcrPhys: number;
	kpcrVa: bigint;
	stackTopVa: bigint;
	lpbOffsets: LpbLayoutOffsets;
	extensionOffsets: LpbExtensionOffsets;
	memoryDescriptorCount: number;
	loadOrderModuleCount: number;
	bootDriverCount: number;
	nextFreePhys: number;
	cpuState: InitialCpuState64;
}

const MASK_64 = 0xffffffffffffffffn;

function alignUpNumber(value: number, alignment: number): number {
	return Math.ceil(value / alignment) * alignment;
}

function alignUpBigInt(value: bigint, alignment: bigint): bigint {
	const rem = value % alignment;
	return rem === 0n ? value : value + (alignment - rem);
}

function decodeUtf16LeZ(bytes: Uint8Array): string {
	let out = '';
	const limit = bytes.byteLength - (bytes.byteLength & 1);
	for (let i = 0; i < limit; i += 2) {
		const code = bytes[i] | (bytes[i + 1] << 8);
		if (code === 0) break;
		out += String.fromCharCode(code);
	}
	return out;
}

function decodeBcdString(value: BcdElementValue | undefined): string | null {
	if (value == null) return null;
	if (typeof value === 'string') return value;
	if (value instanceof Uint8Array) return decodeUtf16LeZ(value);
	return String(value);
}

function decodeBcdNumber(value: BcdElementValue | undefined): number | null {
	if (value == null) return null;
	if (typeof value === 'number') return value;
	if (typeof value === 'boolean') return value ? 1 : 0;
	if (typeof value === 'string') {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : null;
	}
	if (value instanceof Uint8Array && value.byteLength >= 1) {
		const dv = new DataView(value.buffer, value.byteOffset, value.byteLength);
		if (value.byteLength >= 8) return Number(dv.getBigUint64(0, true));
		if (value.byteLength >= 4) return dv.getUint32(0, true);
		return value[0];
	}
	return null;
}

function decodeBcdBoolean(value: BcdElementValue | undefined): boolean | null {
	if (value == null) return null;
	if (typeof value === 'boolean') return value;
	if (typeof value === 'number') return value !== 0;
	if (typeof value === 'string') {
		const lower = value.trim().toLowerCase();
		if (lower === 'true' || lower === 'yes' || lower === '1' || lower === 'on') return true;
		if (lower === 'false' || lower === 'no' || lower === '0' || lower === 'off') return false;
		return null;
	}
	if (value instanceof Uint8Array && value.byteLength >= 1) return value[0] !== 0;
	return null;
}

function decodeBcdStringList(value: BcdElementValue | undefined): string[] {
	if (value == null) return [];
	if (Array.isArray(value)) return value.map((v) => String(v));
	if (typeof value === 'string') return value ? [value] : [];
	if (value instanceof Uint8Array) {
		const out: string[] = [];
		let cur = '';
		const limit = value.byteLength - (value.byteLength & 1);
		for (let i = 0; i < limit; i += 2) {
			const code = value[i] | (value[i + 1] << 8);
			if (code === 0) {
				if (cur.length > 0) out.push(cur);
				cur = '';
			} else {
				cur += String.fromCharCode(code);
			}
		}
		if (cur.length > 0) out.push(cur);
		return out;
	}
	return [];
}

function normalizeElementKey(key: string): string {
	const trimmed = key.trim().toLowerCase();
	if (/^0x[0-9a-f]+$/.test(trimmed)) return trimmed.slice(2).padStart(8, '0');
	if (/^[0-9a-f]{7,8}$/.test(trimmed)) return trimmed.padStart(8, '0');
	return trimmed;
}

function lookupElement(
	elements: Record<string, BcdElementValue> | undefined,
	elementId: number,
	...aliases: string[]
): BcdElementValue | undefined {
	if (!elements) return undefined;
	const hex = elementId.toString(16).padStart(8, '0');
	const wanted = new Set<string>([hex, ...aliases.map((a) => a.toLowerCase())]);
	for (const [k, v] of Object.entries(elements)) {
		if (wanted.has(normalizeElementKey(k))) return v;
	}
	return undefined;
}

function lookupObject(store: BcdObjectStore, guidOrAlias: string): Record<string, BcdElementValue> | undefined {
	const wanted = guidOrAlias.trim().toLowerCase();
	for (const [k, v] of Object.entries(store)) {
		if (k.trim().toLowerCase() === wanted) return v;
	}
	return undefined;
}

function decodeNxPolicy(value: BcdElementValue | undefined, loadOptions: string): NxPolicy {
	if (typeof value === 'string') {
		const lower = value.trim().toLowerCase();
		if (lower === 'optin') return 'OptIn';
		if (lower === 'optout') return 'OptOut';
		if (lower === 'alwaysoff') return 'AlwaysOff';
		if (lower === 'alwayson') return 'AlwaysOn';
	}
	const num = decodeBcdNumber(value);
	if (num === 0) return 'OptIn';
	if (num === 1) return 'OptOut';
	if (num === 2) return 'AlwaysOff';
	if (num === 3) return 'AlwaysOn';
	const m = /\/NOEXECUTE=(OPTIN|OPTOUT|ALWAYSOFF|ALWAYSON)\b/i.exec(loadOptions);
	if (m) {
		const tok = m[1].toUpperCase();
		if (tok === 'OPTOUT') return 'OptOut';
		if (tok === 'ALWAYSOFF') return 'AlwaysOff';
		if (tok === 'ALWAYSON') return 'AlwaysOn';
	}
	return 'OptIn';
}

function decodeHypervisorLaunchType(value: BcdElementValue | undefined): HypervisorLaunchType {
	if (typeof value === 'string') {
		return value.trim().toLowerCase() === 'auto' ? 'Auto' : 'Off';
	}
	const num = decodeBcdNumber(value);
	return num === 1 ? 'Auto' : 'Off';
}

// Detect x86 (32-bit PAE, PE32 0x010B) vs x64 (64-bit Long Mode, PE32+ 0x020B) from a PE image.
export function parsePeHeader(bytes: Uint8Array, name = 'image'): PeHeaderSummary {
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bytes.byteLength < 0x40 || dv.getUint16(0, true) !== 0x5a4d) {
		throw new Error(`${name} is not an MZ image`);
	}
	const pe = dv.getUint32(0x3c, true);
	if (pe + 24 > bytes.byteLength || dv.getUint32(pe, true) !== 0x00004550) {
		throw new Error(`${name} has no PE signature`);
	}
	const machine = dv.getUint16(pe + 4, true);
	const numSections = dv.getUint16(pe + 6, true);
	const timeDateStamp = dv.getUint32(pe + 8, true);
	const optSize = dv.getUint16(pe + 20, true);
	const opt = pe + 24;
	if (opt + optSize > bytes.byteLength) {
		throw new Error(`${name} optional header extends past end of file`);
	}
	const magic = dv.getUint16(opt, true);
	let arch: KernelArch;
	let imageBase: bigint;
	let numRvaAndSizes: number;
	let dataDirOffset: number;
	if (magic === PE32_PLUS_MAGIC) {
		arch = 'x64';
		imageBase = dv.getBigUint64(opt + 24, true);
		numRvaAndSizes = Math.min(16, dv.getUint32(opt + 108, true));
		dataDirOffset = opt + 112;
	} else if (magic === PE32_MAGIC) {
		arch = 'x86';
		imageBase = BigInt(dv.getUint32(opt + 28, true));
		numRvaAndSizes = Math.min(16, dv.getUint32(opt + 92, true));
		dataDirOffset = opt + 96;
	} else {
		throw new Error(`${name} has unsupported PE optional header magic 0x${magic.toString(16)}`);
	}
	const entryRva = dv.getUint32(opt + 16, true);
	const osMajorVersion = dv.getUint16(opt + 40, true);
	const osMinorVersion = dv.getUint16(opt + 42, true);
	const sizeOfImage = dv.getUint32(opt + 56, true);
	const sizeOfHeaders = dv.getUint32(opt + 60, true);
	const checkSum = dv.getUint32(opt + 64, true);
	const subsystem = dv.getUint16(opt + 68, true);

	const dataDirectories: Array<{ rva: number; size: number }> = [];
	for (let i = 0; i < 16; i++) {
		if (i < numRvaAndSizes && dataDirOffset + i * 8 + 8 <= bytes.byteLength) {
			dataDirectories.push({
				rva: dv.getUint32(dataDirOffset + i * 8, true),
				size: dv.getUint32(dataDirOffset + i * 8 + 4, true),
			});
		} else {
			dataDirectories.push({ rva: 0, size: 0 });
		}
	}

	const sections: PeHeaderSummary['sections'] = [];
	const secStart = opt + optSize;
	for (let i = 0; i < numSections; i++) {
		const s = secStart + i * 40;
		if (s + 40 > bytes.byteLength) break;
		let secName = '';
		for (let j = 0; j < 8; j++) {
			const c = bytes[s + j];
			if (c === 0) break;
			secName += String.fromCharCode(c);
		}
		sections.push({
			name: secName,
			virtualSize: dv.getUint32(s + 8, true),
			virtualAddress: dv.getUint32(s + 12, true),
			rawSize: dv.getUint32(s + 16, true),
			rawOffset: dv.getUint32(s + 20, true),
			characteristics: dv.getUint32(s + 36, true),
		});
	}

	return {
		arch,
		magic,
		machine,
		imageBase,
		entryRva,
		sizeOfImage,
		sizeOfHeaders,
		checkSum,
		timeDateStamp,
		osMajorVersion,
		osMinorVersion,
		subsystem,
		dataDirectories,
		sections,
	};
}

export function detectKernelArch(ntoskrnlBytes: Uint8Array): KernelArch {
	return parsePeHeader(ntoskrnlBytes, 'ntoskrnl.exe').arch;
}

// Resolve {bootmgr}, {default}/{current}, SystemRoot, OsLoaderOptions, NxPolicy,
// HypervisorLaunchType and kernel architecture from a BCD object store.
export function parseBcdElements(
	store: BcdObjectStore,
	options: {
		ntoskrnlBytes?: Uint8Array;
		osMajorVersion?: number;
		osMinorVersion?: number;
		osBuildNumber?: number;
	} = {}
): BcdBootPlan {
	const bootmgrObj = lookupObject(store, '{bootmgr}') ?? lookupObject(store, BCD_GUID_BOOTMGR) ?? {};
	const defaultGuidRaw =
		decodeBcdString(lookupElement(bootmgrObj, BCD_ELEMENT.DefaultObject, 'DefaultObject', 'default')) ??
		(lookupObject(store, '{default}') ? '{default}' : lookupObject(store, '{current}') ? '{current}' : BCD_GUID_CURRENT);

	const targetGuid = defaultGuidRaw.trim();
	const rawTarget =
		lookupObject(store, targetGuid) ??
		lookupObject(store, '{default}') ??
		lookupObject(store, '{current}') ??
		lookupObject(store, BCD_GUID_CURRENT) ??
		{};

	// Merge inherited BCD objects (for example {globalsettings} or {bootloadersettings}).
	const merged: Record<string, BcdElementValue> = {};
	const inherited = decodeBcdStringList(
		lookupElement(rawTarget, BCD_ELEMENT.InheritedObjects, 'InheritedObjects', 'inherit')
	);
	for (const parentGuid of inherited) {
		const parentObj = lookupObject(store, parentGuid);
		if (parentObj) Object.assign(merged, parentObj);
	}
	Object.assign(merged, rawTarget);

	const systemRoot =
		decodeBcdString(lookupElement(merged, BCD_ELEMENT.SystemRoot, 'SystemRoot', 'systemroot')) ?? '\\Windows';
	const applicationPath =
		decodeBcdString(lookupElement(merged, BCD_ELEMENT.ApplicationPath, 'ApplicationPath', 'path')) ??
		'\\Windows\\system32\\winload.exe';
	const description =
		decodeBcdString(lookupElement(merged, BCD_ELEMENT.Description, 'Description', 'description')) ?? 'Windows';
	const kernelPath =
		decodeBcdString(lookupElement(merged, BCD_ELEMENT.KernelPath, 'KernelPath', 'kernel')) ?? 'ntoskrnl.exe';
	const halPath = decodeBcdString(lookupElement(merged, BCD_ELEMENT.HalPath, 'HalPath', 'hal')) ?? 'hal.dll';

	const quietBoot =
		decodeBcdBoolean(lookupElement(merged, BCD_ELEMENT.QuietBoot, 'QuietBoot', 'quietboot')) ?? true;
	const noVga = decodeBcdBoolean(lookupElement(merged, BCD_ELEMENT.NoVga, 'NoVga', 'novga')) ?? true;

	let osLoaderOptions =
		decodeBcdString(
			lookupElement(merged, BCD_ELEMENT.OsLoaderOptions, 'OsLoaderOptions', 'loadoptions', 'loadoptionsstring')
		) ?? '';

	const nxPolicy = decodeNxPolicy(lookupElement(merged, BCD_ELEMENT.NxPolicy, 'NxPolicy', 'nx'), osLoaderOptions);
	const hypervisorLaunchType = decodeHypervisorLaunchType(
		lookupElement(merged, BCD_ELEMENT.HypervisorLaunchType, 'HypervisorLaunchType', 'hypervisorlaunchtype')
	);

	// Synthesize canonical OsLoaderOptions flags when the BCD store only specifies discrete elements.
	const optionTokens: string[] = osLoaderOptions.trim() ? osLoaderOptions.trim().split(/\s+/) : [];
	const hasToken = (prefix: string) => optionTokens.some((t) => t.toUpperCase().startsWith(prefix.toUpperCase()));
	if (!hasToken('/FASTDETECT')) optionTokens.push('/FASTDETECT');
	if (!hasToken('/NOEXECUTE=')) optionTokens.push(`/NOEXECUTE=${nxPolicy.toUpperCase()}`);
	if (quietBoot && !hasToken('/QUIETBOOT')) optionTokens.push('/QUIETBOOT');
	if (noVga && !hasToken('/NOVGA')) optionTokens.push('/NOVGA');
	osLoaderOptions = optionTokens.join(' ');

	const timeoutSeconds =
		decodeBcdNumber(lookupElement(bootmgrObj, BCD_ELEMENT.Timeout, 'Timeout', 'timeout')) ?? 0;

	let arch: KernelArch = 'x64';
	let osMajorVersion = options.osMajorVersion ?? 10;
	let osMinorVersion = options.osMinorVersion ?? 0;
	if (options.ntoskrnlBytes) {
		const pe = parsePeHeader(options.ntoskrnlBytes, 'ntoskrnl.exe');
		arch = pe.arch;
		if (options.osMajorVersion === undefined && pe.osMajorVersion > 0) osMajorVersion = pe.osMajorVersion;
		if (options.osMinorVersion === undefined && pe.osMajorVersion > 0) osMinorVersion = pe.osMinorVersion;
	}

	const osBuildNumber =
		options.osBuildNumber ??
		(osMajorVersion === 10
			? 22631
			: osMajorVersion === 6 && osMinorVersion === 3
				? 9600
				: osMajorVersion === 6 && osMinorVersion === 1
					? 7601
					: 6002);

	return {
		bootmgrGuid: BCD_GUID_BOOTMGR,
		targetGuid,
		description,
		systemRoot,
		applicationPath,
		kernelPath,
		halPath,
		osLoaderOptions,
		nxPolicy,
		hypervisorLaunchType,
		quietBoot,
		noVga,
		timeoutSeconds,
		arch,
		osMajorVersion,
		osMinorVersion,
		osBuildNumber,
	};
}

export function buildDefaultWin11BcdPlan(overrides: Partial<BcdBootPlan> = {}): BcdBootPlan {
	return {
		bootmgrGuid: BCD_GUID_BOOTMGR,
		targetGuid: BCD_GUID_CURRENT,
		description: 'Windows 11',
		systemRoot: '\\Windows',
		applicationPath: '\\Windows\\system32\\winload.efi',
		kernelPath: 'ntoskrnl.exe',
		halPath: 'hal.dll',
		osLoaderOptions: '/FASTDETECT /NOEXECUTE=OPTIN /QUIETBOOT /NOVGA',
		nxPolicy: 'OptIn',
		hypervisorLaunchType: 'Off',
		quietBoot: true,
		noVga: true,
		timeoutSeconds: 0,
		arch: 'x64',
		osMajorVersion: 10,
		osMinorVersion: 0,
		osBuildNumber: 22631,
		...overrides,
	};
}

export function buildBcdPlanForRelease(
	release: WindowsReleasePreset,
	overrides: Partial<BcdBootPlan> = {}
): BcdBootPlan {
	const presets: Record<
		WindowsReleasePreset,
		{ description: string; major: number; minor: number; build: number; appPath: string }
	> = {
		vista: {
			description: 'Windows Vista',
			major: 6,
			minor: 0,
			build: 6002,
			appPath: '\\Windows\\system32\\winload.exe',
		},
		win7: {
			description: 'Windows 7',
			major: 6,
			minor: 1,
			build: 7601,
			appPath: '\\Windows\\system32\\winload.exe',
		},
		win81: {
			description: 'Windows 8.1',
			major: 6,
			minor: 3,
			build: 9600,
			appPath: '\\Windows\\system32\\winload.exe',
		},
		win10: {
			description: 'Windows 10',
			major: 10,
			minor: 0,
			build: 19045,
			appPath: '\\Windows\\system32\\winload.efi',
		},
		win11: {
			description: 'Windows 11',
			major: 10,
			minor: 0,
			build: 22631,
			appPath: '\\Windows\\system32\\winload.efi',
		},
	};
	const p = presets[release];
	return buildDefaultWin11BcdPlan({
		description: p.description,
		applicationPath: p.appPath,
		osMajorVersion: p.major,
		osMinorVersion: p.minor,
		osBuildNumber: p.build,
		...overrides,
	});
}

function readAsciiZ(ram: Uint8Array, offset: number, maxLen = 256): string {
	let out = '';
	const limit = Math.min(ram.byteLength, offset + maxLen);
	for (let p = offset; p < limit; p++) {
		const c = ram[p];
		if (c === 0) break;
		out += String.fromCharCode(c);
	}
	return out;
}

// Load a PE32 or PE32+ image into guest RAM, apply base relocations (DIR64 / HIGHLOW),
// and collect its export and import metadata.
export function loadPeImageIntoGuestRam(ram: Uint8Array, opts: PeLoadOptions): LoadedPeModule {
	const header = parsePeHeader(opts.bytes, opts.name);
	const alignedImageSize = alignUpNumber(Math.max(header.sizeOfImage, PAGE_SIZE), PAGE_SIZE);
	const physBase = opts.physBase;
	if (physBase < 0 || physBase + alignedImageSize > ram.byteLength) {
		throw new Error(
			`${opts.name} (0x${alignedImageSize.toString(16)} bytes) does not fit at phys 0x${physBase.toString(16)}`
		);
	}

	const vaBase =
		opts.vaBase ??
		(header.arch === 'x64'
			? KERNEL_VA_BASE_64 + BigInt(physBase)
			: KERNEL_VA_BASE_32 + BigInt(physBase));

	ram.fill(0, physBase, physBase + alignedImageSize);
	const headerCopyLen = Math.min(header.sizeOfHeaders, opts.bytes.byteLength, alignedImageSize);
	ram.set(opts.bytes.subarray(0, headerCopyLen), physBase);

	for (const sec of header.sections) {
		const copyLen = Math.min(
			sec.rawSize,
			sec.virtualSize > 0 ? sec.virtualSize : sec.rawSize,
			Math.max(0, opts.bytes.byteLength - sec.rawOffset)
		);
		if (copyLen > 0 && sec.rawOffset > 0 && sec.virtualAddress + copyLen <= alignedImageSize) {
			ram.set(opts.bytes.subarray(sec.rawOffset, sec.rawOffset + copyLen), physBase + sec.virtualAddress);
		}
	}

	const dv = new DataView(ram.buffer, ram.byteOffset, ram.byteLength);

	// Apply base relocations when the assigned VA differs from ImageBase.
	const delta = (vaBase - header.imageBase) & MASK_64;
	const relocDir = header.dataDirectories[5];
	let relocationsApplied = 0;
	if (delta !== 0n && relocDir.rva > 0 && relocDir.size >= 8) {
		let off = relocDir.rva;
		const end = Math.min(relocDir.rva + relocDir.size, alignedImageSize);
		const delta32 = Number(delta & 0xffffffffn) | 0;
		while (off + 8 <= end) {
			const pageRva = dv.getUint32(physBase + off, true);
			const blockSize = dv.getUint32(physBase + off + 4, true);
			if (blockSize < 8 || off + blockSize > end) break;
			const entryCount = (blockSize - 8) >>> 1;
			for (let i = 0; i < entryCount; i++) {
				const entry = dv.getUint16(physBase + off + 8 + i * 2, true);
				const kind = entry >>> 12;
				const rva = pageRva + (entry & 0x0fff);
				const at = physBase + rva;
				if (kind === IMAGE_REL_BASED_ABSOLUTE) continue;
				if (kind === IMAGE_REL_BASED_DIR64) {
					if (rva + 8 <= alignedImageSize) {
						const cur = dv.getBigUint64(at, true);
						dv.setBigUint64(at, (cur + delta) & MASK_64, true);
						relocationsApplied++;
					}
				} else if (kind === IMAGE_REL_BASED_HIGHLOW) {
					if (rva + 4 <= alignedImageSize) {
						const cur = dv.getUint32(at, true);
						dv.setUint32(at, (cur + delta32) >>> 0, true);
						relocationsApplied++;
					}
				} else if (kind === IMAGE_REL_BASED_LOW) {
					if (rva + 2 <= alignedImageSize) {
						const cur = dv.getUint16(at, true);
						dv.setUint16(at, (cur + (delta32 & 0xffff)) & 0xffff, true);
						relocationsApplied++;
					}
				} else if (kind === IMAGE_REL_BASED_HIGH) {
					if (rva + 2 <= alignedImageSize) {
						const cur = dv.getUint16(at, true);
						dv.setUint16(at, (cur + ((delta32 >>> 16) & 0xffff)) & 0xffff, true);
						relocationsApplied++;
					}
				}
			}
			off += blockSize;
		}
	}

	// Parse Export Directory.
	const exportsByName = new Map<string, number>();
	const exportsByOrdinal = new Map<number, number>();
	const exportDir = header.dataDirectories[0];
	if (exportDir.rva > 0 && exportDir.size >= 40 && exportDir.rva + 40 <= alignedImageSize) {
		const expBase = physBase + exportDir.rva;
		const ordinalBase = dv.getUint32(expBase + 16, true);
		const numFunctions = dv.getUint32(expBase + 20, true);
		const numNames = dv.getUint32(expBase + 24, true);
		const funcsRva = dv.getUint32(expBase + 28, true);
		const namesRva = dv.getUint32(expBase + 32, true);
		const ordsRva = dv.getUint32(expBase + 36, true);
		for (let i = 0; i < numFunctions; i++) {
			const funcOff = physBase + funcsRva + i * 4;
			if (funcOff + 4 > physBase + alignedImageSize) break;
			const rva = dv.getUint32(funcOff, true);
			if (rva !== 0) exportsByOrdinal.set(ordinalBase + i, rva);
		}
		for (let i = 0; i < numNames; i++) {
			const namePtrOff = physBase + namesRva + i * 4;
			const ordOff = physBase + ordsRva + i * 2;
			if (namePtrOff + 4 > physBase + alignedImageSize || ordOff + 2 > physBase + alignedImageSize) break;
			const symNameRva = dv.getUint32(namePtrOff, true);
			const ordIndex = dv.getUint16(ordOff, true);
			const symName = readAsciiZ(ram, physBase + symNameRva, 256);
			const rva = exportsByOrdinal.get(ordinalBase + ordIndex);
			if (symName && rva !== undefined) exportsByName.set(symName, rva);
		}
	}

	// Parse Import Directory module list.
	const imports: string[] = [];
	const importDir = header.dataDirectories[1];
	if (importDir.rva > 0 && importDir.rva + 20 <= alignedImageSize) {
		for (let d = physBase + importDir.rva; d + 20 <= physBase + alignedImageSize; d += 20) {
			const nameRva = dv.getUint32(d + 12, true);
			if (nameRva === 0) break;
			const dllName = readAsciiZ(ram, physBase + nameRva, 128);
			if (dllName) imports.push(dllName);
		}
	}

	return {
		name: opts.name,
		fullPath: opts.fullPath ?? `\\Windows\\system32\\${opts.name}`,
		arch: header.arch,
		physBase,
		vaBase,
		preferredBase: header.imageBase,
		sizeOfImage: alignedImageSize,
		entryVa: (vaBase + BigInt(header.entryRva)) & MASK_64,
		checkSum: header.checkSum,
		timeDateStamp: header.timeDateStamp,
		relocationsApplied,
		exportsByName,
		exportsByOrdinal,
		exportDir,
		importDir,
		imports,
		memoryType: opts.memoryType ?? LoaderMemoryType.SystemCode,
		ldrEntryVa: 0n,
		ldrEntryPhys: 0,
	};
}

// Resolve cross-module IAT imports across all loaded kernel and boot-driver modules.
export function resolveModuleImports(
	ram: Uint8Array,
	modules: LoadedPeModule[],
	options: { allowUnresolved?: boolean } = {}
): ResolvedImportStats {
	const dv = new DataView(ram.buffer, ram.byteOffset, ram.byteLength);
	const byName = new Map<string, LoadedPeModule>();
	for (const mod of modules) {
		byName.set(mod.name.toLowerCase(), mod);
		const baseNoExt = mod.name.toLowerCase().replace(/\.(dll|exe|sys)$/i, '');
		if (!byName.has(baseNoExt)) byName.set(baseNoExt, mod);
	}

	const resolveExport = (
		target: LoadedPeModule,
		symbol: string | number,
		depth = 0
	): bigint | undefined => {
		const rva =
			typeof symbol === 'number'
				? target.exportsByOrdinal.get(symbol)
				: target.exportsByName.get(symbol);
		if (rva === undefined) return undefined;
		// Handle forwarded exports pointing inside the export directory (e.g. "HAL.HalFoo").
		if (
			rva >= target.exportDir.rva &&
			rva < target.exportDir.rva + target.exportDir.size &&
			depth < 4
		) {
			const fwd = readAsciiZ(ram, target.physBase + rva, 128);
			const dot = fwd.indexOf('.');
			if (dot <= 0) return undefined;
			const fwdModName = fwd.slice(0, dot).toLowerCase();
			const fwdSym = fwd.slice(dot + 1);
			const fwdMod = byName.get(`${fwdModName}.dll`) ?? byName.get(fwdModName);
			if (!fwdMod) return undefined;
			const symKey = fwdSym.startsWith('#') ? Number(fwdSym.slice(1)) : fwdSym;
			return resolveExport(fwdMod, symKey, depth + 1);
		}
		return (target.vaBase + BigInt(rva)) & MASK_64;
	};

	let resolvedCount = 0;
	let modulesBound = 0;

	for (const mod of modules) {
		if (mod.importDir.rva === 0) continue;
		const is64 = mod.arch === 'x64';
		const thunkSize = is64 ? 8 : 4;
		let boundAny = false;

		for (let d = mod.physBase + mod.importDir.rva; d + 20 <= mod.physBase + mod.sizeOfImage; d += 20) {
			const iltRva = dv.getUint32(d, true);
			const nameRva = dv.getUint32(d + 12, true);
			const iatRva = dv.getUint32(d + 16, true);
			if (nameRva === 0) break;
			const dllName = readAsciiZ(ram, mod.physBase + nameRva, 128);
			const target = byName.get(dllName.toLowerCase());
			if (!target) {
				if (options.allowUnresolved) continue;
				throw new Error(`${mod.name} imports ${dllName}, which is not loaded`);
			}
			const lookupBase = iltRva !== 0 ? iltRva : iatRva;
			for (let i = 0; ; i++) {
				const lookupOff = mod.physBase + lookupBase + i * thunkSize;
				const iatOff = mod.physBase + iatRva + i * thunkSize;
				if (lookupOff + thunkSize > mod.physBase + mod.sizeOfImage) break;
				if (iatOff + thunkSize > mod.physBase + mod.sizeOfImage) break;

				let symbol: string | number;
				if (is64) {
					const thunk = dv.getBigUint64(lookupOff, true);
					if (thunk === 0n) break;
					if ((thunk & (1n << 63n)) !== 0n) {
						symbol = Number(thunk & 0xffffn);
					} else {
						symbol = readAsciiZ(ram, mod.physBase + Number(thunk & 0xffffffffn) + 2, 256);
					}
				} else {
					const thunk = dv.getUint32(lookupOff, true);
					if (thunk === 0) break;
					if ((thunk & 0x80000000) !== 0) {
						symbol = thunk & 0xffff;
					} else {
						symbol = readAsciiZ(ram, mod.physBase + thunk + 2, 256);
					}
				}

				const resolvedVa = resolveExport(target, symbol);
				if (resolvedVa === undefined) {
					if (options.allowUnresolved) continue;
					throw new Error(`${mod.name}: ${dllName}!${symbol} is not exported`);
				}
				if (is64) {
					dv.setBigUint64(iatOff, resolvedVa, true);
				} else {
					dv.setUint32(iatOff, Number(resolvedVa & 0xffffffffn) >>> 0, true);
				}
				resolvedCount++;
				boundAny = true;
			}
		}
		if (boundAny) modulesBound++;
	}

	return { resolvedCount, modulesBound };
}

// Construct 4-level x86-64 page tables (PML4 -> PDPT -> PD -> PT / 2 MiB large pages) in guest RAM.
export function buildKernelPageTables64(
	ram: Uint8Array,
	options: PageTableBuildOptions
): PageTableBuildResult {
	const dv = new DataView(ram.buffer, ram.byteOffset, ram.byteLength);
	const poolStart = alignUpNumber(options.tablePoolPhys, PAGE_SIZE);
	const poolLimit = options.tablePoolLimit ?? ram.byteLength;
	let nextPhys = poolStart;
	let pagesAllocated = 0;

	const allocPage = (): number => {
		if (nextPhys + PAGE_SIZE > poolLimit || nextPhys + PAGE_SIZE > ram.byteLength) {
			throw new Error(`page table pool exhausted at phys 0x${nextPhys.toString(16)}`);
		}
		const phys = nextPhys;
		nextPhys += PAGE_SIZE;
		pagesAllocated++;
		ram.fill(0, phys, phys + PAGE_SIZE);
		return phys;
	};

	const pml4Phys = allocPage();

	const ensureChildTable = (tablePhys: number, index: number): number => {
		const off = tablePhys + index * 8;
		const existing = dv.getBigUint64(off, true);
		if ((existing & PTE_PRESENT) !== 0n && (existing & PTE_PS) === 0n) {
			return Number(existing & PTE_ADDR_MASK_4K);
		}
		const childPhys = allocPage();
		dv.setBigUint64(off, BigInt(childPhys) | PTE_PRESENT | PTE_WRITABLE, true);
		return childPhys;
	};

	const mapPage4K = (va: bigint, pa: bigint, flags: bigint): void => {
		const pml4Idx = Number((va >> 39n) & 0x1ffn);
		const pdptIdx = Number((va >> 30n) & 0x1ffn);
		const pdIdx = Number((va >> 21n) & 0x1ffn);
		const ptIdx = Number((va >> 12n) & 0x1ffn);

		const pdptPhys = ensureChildTable(pml4Phys, pml4Idx);
		const pdPhys = ensureChildTable(pdptPhys, pdptIdx);
		const ptPhys = ensureChildTable(pdPhys, pdIdx);
		dv.setBigUint64(ptPhys + ptIdx * 8, (pa & PTE_ADDR_MASK_4K) | PTE_PRESENT | flags, true);
	};

	const mapPage2M = (va: bigint, pa: bigint, flags: bigint): void => {
		const pml4Idx = Number((va >> 39n) & 0x1ffn);
		const pdptIdx = Number((va >> 30n) & 0x1ffn);
		const pdIdx = Number((va >> 21n) & 0x1ffn);

		const pdptPhys = ensureChildTable(pml4Phys, pml4Idx);
		const pdPhys = ensureChildTable(pdptPhys, pdptIdx);
		dv.setBigUint64(pdPhys + pdIdx * 8, (pa & PTE_ADDR_MASK_2M) | PTE_PRESENT | PTE_PS | flags, true);
	};

	const mapRange = (region: KernelPageRegion): void => {
		let flags = 0n;
		if (region.writable !== false) flags |= PTE_WRITABLE;
		if (region.executable === false) flags |= PTE_NX;
		if (region.cacheDisable) flags |= PTE_PCD;
		if (region.writeThrough) flags |= PTE_PWT;
		if (region.global) flags |= PTE_GLOBAL;

		const step2M = BigInt(LARGE_PAGE_SIZE_2M);
		const step4K = BigInt(PAGE_SIZE);
		let va = region.vaBase & ~0xfffn;
		let pa = region.physBase & ~0xfffn;
		const end = alignUpBigInt(va + region.size, step4K);

		while (va < end) {
			const canUse2M =
				region.largePage === true &&
				(va & (step2M - 1n)) === 0n &&
				(pa & (step2M - 1n)) === 0n &&
				end - va >= step2M;
			if (canUse2M) {
				mapPage2M(va, pa, flags);
				va += step2M;
				pa += step2M;
			} else {
				mapPage4K(va, pa, flags);
				va += step4K;
				pa += step4K;
			}
		}
	};

	// 1. Identity map low memory (0..ramSize).
	const identityLimit = alignUpBigInt(BigInt(options.ramSize), BigInt(PAGE_SIZE));
	mapRange({
		vaBase: 0n,
		physBase: 0n,
		size: identityLimit,
		writable: true,
		executable: true,
		largePage: options.useLargePagesForIdentity !== false,
	});

	// 2. Map higher-half kernel direct window (0xFFFFF80000000000 + phys) when requested or when no
	// explicit regions are passed, plus any caller-specified kernel regions.
	const kernelVaBase = options.kernelVaBase ?? KERNEL_VA_BASE_64;
	if (options.mapKseg0Direct !== false) {
		mapRange({
			vaBase: kernelVaBase,
			physBase: 0n,
			size: identityLimit,
			writable: true,
			executable: true,
			largePage: true,
			global: true,
		});
	}
	if (options.kernelRegions) {
		for (const reg of options.kernelRegions) {
			mapRange(reg);
		}
	}

	// 3. Map Local APIC (0xFEE00000) and IOAPIC (0xFEC00000) MMIO with PCD | PWT | NX.
	const apicLocalPhys = options.apicLocalPhys ?? APIC_LOCAL_PHYS;
	const ioapicPhys = options.ioapicPhys ?? IOAPIC_PHYS;
	const apicLocalVa = kernelVaBase + apicLocalPhys;
	const ioapicVa = kernelVaBase + ioapicPhys;
	if (options.mapApicMmio !== false) {
		for (const mmioPhys of [apicLocalPhys, ioapicPhys]) {
			const mmioFlags = PTE_WRITABLE | PTE_PCD | PTE_PWT | PTE_NX;
			mapPage4K(mmioPhys, mmioPhys, mmioFlags);
			mapPage4K(kernelVaBase + mmioPhys, mmioPhys, mmioFlags);
		}
	}

	// 4. Map framebuffer LFB (uncacheable/write-through, NX).
	const lfbPhys = options.lfbPhys ?? DEFAULT_LFB_PHYS;
	const lfbSize = options.lfbSize ?? 0;
	const lfbVa = options.lfbVa ?? kernelVaBase + lfbPhys;
	if (lfbSize > 0) {
		mapRange({
			vaBase: lfbPhys,
			physBase: lfbPhys,
			size: BigInt(lfbSize),
			writable: true,
			executable: false,
			writeThrough: true,
			largePage: lfbSize >= LARGE_PAGE_SIZE_2M,
		});
		mapRange({
			vaBase: lfbVa,
			physBase: lfbPhys,
			size: BigInt(lfbSize),
			writable: true,
			executable: false,
			writeThrough: true,
			largePage: lfbSize >= LARGE_PAGE_SIZE_2M,
		});
	}

	return {
		cr3Phys: pml4Phys,
		pml4Phys,
		pagesAllocated,
		nextFreePhys: nextPhys,
		identityLimit,
		apicLocalVa,
		ioapicVa,
		lfbVa,
	};
}

// Walk 4-level x86-64 page tables in guest RAM to translate a canonical VA to its PA and attributes.
export function walkPageTables64(ram: Uint8Array, cr3Phys: number, va: bigint): PageWalkResult {
	const dv = new DataView(ram.buffer, ram.byteOffset, ram.byteLength);
	const pml4Index = Number((va >> 39n) & 0x1ffn);
	const pdptIndex = Number((va >> 30n) & 0x1ffn);
	const pdIndex = Number((va >> 21n) & 0x1ffn);
	const ptIndex = Number((va >> 12n) & 0x1ffn);

	const unmapped = (rawPte = 0n): PageWalkResult => ({
		present: false,
		physAddr: 0n,
		pageSize: 0,
		writable: false,
		executable: false,
		nx: true,
		cacheDisable: false,
		writeThrough: false,
		rawPte,
		pml4Index,
		pdptIndex,
		pdIndex,
		ptIndex,
	});

	const readEntry = (tablePhys: number, index: number): bigint | null => {
		const off = tablePhys + index * 8;
		if (off < 0 || off + 8 > ram.byteLength) return null;
		return dv.getBigUint64(off, true);
	};

	const pml4e = readEntry(cr3Phys & ~0xfff, pml4Index);
	if (pml4e === null || (pml4e & PTE_PRESENT) === 0n) return unmapped(pml4e ?? 0n);

	const pdptPhys = Number(pml4e & PTE_ADDR_MASK_4K);
	const pdpte = readEntry(pdptPhys, pdptIndex);
	if (pdpte === null || (pdpte & PTE_PRESENT) === 0n) return unmapped(pdpte ?? 0n);

	// 1 GiB huge page support if PS bit is set in PDPT.
	if ((pdpte & PTE_PS) !== 0n) {
		const physAddr = (pdpte & 0x000fffffc0000000n) | (va & 0x3fffffffn);
		const nx = (pml4e & PTE_NX) !== 0n || (pdpte & PTE_NX) !== 0n;
		return {
			present: true,
			physAddr,
			pageSize: 0x40000000,
			writable: (pml4e & PTE_WRITABLE) !== 0n && (pdpte & PTE_WRITABLE) !== 0n,
			executable: !nx,
			nx,
			cacheDisable: (pdpte & PTE_PCD) !== 0n,
			writeThrough: (pdpte & PTE_PWT) !== 0n,
			rawPte: pdpte,
			pml4Index,
			pdptIndex,
			pdIndex,
			ptIndex,
		};
	}

	const pdPhys = Number(pdpte & PTE_ADDR_MASK_4K);
	const pde = readEntry(pdPhys, pdIndex);
	if (pde === null || (pde & PTE_PRESENT) === 0n) return unmapped(pde ?? 0n);

	// 2 MiB large page.
	if ((pde & PTE_PS) !== 0n) {
		const physAddr = (pde & PTE_ADDR_MASK_2M) | (va & 0x1fffffn);
		const nx = (pml4e & PTE_NX) !== 0n || (pdpte & PTE_NX) !== 0n || (pde & PTE_NX) !== 0n;
		return {
			present: true,
			physAddr,
			pageSize: LARGE_PAGE_SIZE_2M,
			writable:
				(pml4e & PTE_WRITABLE) !== 0n &&
				(pdpte & PTE_WRITABLE) !== 0n &&
				(pde & PTE_WRITABLE) !== 0n,
			executable: !nx,
			nx,
			cacheDisable: (pde & PTE_PCD) !== 0n,
			writeThrough: (pde & PTE_PWT) !== 0n,
			rawPte: pde,
			pml4Index,
			pdptIndex,
			pdIndex,
			ptIndex,
		};
	}

	const ptPhys = Number(pde & PTE_ADDR_MASK_4K);
	const pte = readEntry(ptPhys, ptIndex);
	if (pte === null || (pte & PTE_PRESENT) === 0n) return unmapped(pte ?? 0n);

	const physAddr = (pte & PTE_ADDR_MASK_4K) | (va & 0xfffn);
	const nx =
		(pml4e & PTE_NX) !== 0n ||
		(pdpte & PTE_NX) !== 0n ||
		(pde & PTE_NX) !== 0n ||
		(pte & PTE_NX) !== 0n;

	return {
		present: true,
		physAddr,
		pageSize: PAGE_SIZE,
		writable:
			(pml4e & PTE_WRITABLE) !== 0n &&
			(pdpte & PTE_WRITABLE) !== 0n &&
			(pde & PTE_WRITABLE) !== 0n &&
			(pte & PTE_WRITABLE) !== 0n,
		executable: !nx,
		nx,
		cacheDisable: (pte & PTE_PCD) !== 0n,
		writeThrough: (pte & PTE_PWT) !== 0n,
		rawPte: pte,
		pml4Index,
		pdptIndex,
		pdIndex,
		ptIndex,
	};
}

// Compute exact LOADER_PARAMETER_BLOCK field offsets for x64 or x86 and NT 6.x / 10.0.
export function getLoaderBlockOffsets(
	arch: KernelArch,
	osMajorVersion: number,
	osMinorVersion: number
): LpbLayoutOffsets {
	const ptrSize = arch === 'x64' ? 8 : 4;
	const listSize = ptrSize * 2;
	const hasWin8Lists = osMajorVersion > 6 || (osMajorVersion === 6 && osMinorVersion >= 2);

	let off = 0;
	const osMajorOff = off;
	off += 4;
	const osMinorOff = off;
	off += 4;
	const lengthOff = off;
	off += 4;
	const osLoaderSecurityVersion = off;
	off += 4;

	const loadOrderListHead = off;
	off += listSize;
	const memoryDescriptorListHead = off;
	off += listSize;
	const bootDriverListHead = off;
	off += listSize;

	let earlyLaunchListHead: number | null = null;
	let coreDriverListHead: number | null = null;
	if (hasWin8Lists) {
		earlyLaunchListHead = off;
		off += listSize;
		coreDriverListHead = off;
		off += listSize;
	}

	const kernelStack = off;
	off += ptrSize;
	const prcb = off;
	off += ptrSize;
	const process = off;
	off += ptrSize;
	const thread = off;
	off += ptrSize;

	const registryLength = off;
	off += 4;
	if (arch === 'x64') off += 4; // 8-byte alignment for RegistryBase pointer
	const registryBase = off;
	off += ptrSize;
	const configurationRoot = off;
	off += ptrSize;
	const arcBootDeviceName = off;
	off += ptrSize;
	const arcHalDeviceName = off;
	off += ptrSize;
	const ntBootPathName = off;
	off += ptrSize;
	const ntHalPathName = off;
	off += ptrSize;
	const loadOptions = off;
	off += ptrSize;
	const nlsData = off;
	off += ptrSize;
	const arcDiskInformation = off;
	off += ptrSize;
	const extension = off;
	off += ptrSize;

	return {
		arch,
		ptrSize,
		osMajorVersion: osMajorOff,
		osMinorVersion: osMinorOff,
		length: lengthOff,
		osLoaderSecurityVersion,
		loadOrderListHead,
		memoryDescriptorListHead,
		bootDriverListHead,
		earlyLaunchListHead,
		coreDriverListHead,
		kernelStack,
		prcb,
		process,
		thread,
		registryLength,
		registryBase,
		configurationRoot,
		arcBootDeviceName,
		arcHalDeviceName,
		ntBootPathName,
		ntHalPathName,
		loadOptions,
		nlsData,
		arcDiskInformation,
		extension,
		totalSize: alignUpNumber(off, 16),
	};
}

export function getLoaderExtensionOffsets(arch: KernelArch): LpbExtensionOffsets {
	const ptrSize = arch === 'x64' ? 8 : 4;
	return {
		size: 0x00,
		majorVersion: 0x04,
		minorVersion: 0x08,
		buildNumber: 0x0c,
		loaderPagesSpanned: 0x10,
		acpiRsdp: 0x18,
		acpiTableSize: 0x18 + ptrSize,
		hypervisorEnlightenments: 0x20 + ptrSize,
		firmwareType: 0x24 + ptrSize,
		totalSize: alignUpNumber(0x30 + ptrSize, 16),
	};
}

function e820TypeToLoaderMemoryType(e820Type: number): number {
	switch (e820Type) {
		case 1:
			return LoaderMemoryType.Free;
		case 3:
			return LoaderMemoryType.FirmwareTemporary;
		case 4:
			return LoaderMemoryType.FirmwarePermanent;
		case 5:
			return LoaderMemoryType.Bad;
		default:
			return LoaderMemoryType.SpecialMemory;
	}
}

// Synthesize the LOADER_PARAMETER_BLOCK (x64 or x86), KLDR_DATA_TABLE_ENTRY list,
// MEMORY_ALLOCATION_DESCRIPTOR list, SYSTEM hive, NLS tables, LOADER_PARAMETER_EXTENSION,
// GDT, KPCR, bootstrap stack, and InitialCpuState64 for KiSystemStartup.
export function buildLoaderParameterBlock64(options: BuildLoaderBlockOptions): LoaderBlockBuildResult {
	const { ram, plan, modules, e820Map, systemHive, nls } = options;
	const dv = new DataView(ram.buffer, ram.byteOffset, ram.byteLength);
	const is64 = plan.arch === 'x64';
	const kernelVaBase = options.kernelVaBase ?? (is64 ? KERNEL_VA_BASE_64 : KSEG0_BASE_32);
	const lpbOffsets = getLoaderBlockOffsets(plan.arch, plan.osMajorVersion, plan.osMinorVersion);
	const extensionOffsets = getLoaderExtensionOffsets(plan.arch);

	let cursor = alignUpNumber(options.heapBasePhys, 16);
	const toVa = (phys: number): bigint => (kernelVaBase + BigInt(phys)) & MASK_64;
	const toPhys = (va: bigint): number => Number(va - kernelVaBase);

	const alloc = (size: number, align = 16): { phys: number; va: bigint } => {
		const phys = alignUpNumber(cursor, align);
		if (phys + size > ram.byteLength) {
			throw new Error(`loader heap overflow allocating 0x${size.toString(16)} bytes at 0x${phys.toString(16)}`);
		}
		ram.fill(0, phys, phys + size);
		cursor = phys + size;
		return { phys, va: toVa(phys) };
	};

	const writePtr = (phys: number, va: bigint): void => {
		if (is64) dv.setBigUint64(phys, va & MASK_64, true);
		else dv.setUint32(phys, Number(va & 0xffffffffn) >>> 0, true);
	};

	const readPtr = (phys: number): bigint => {
		if (is64) return dv.getBigUint64(phys, true);
		return BigInt(dv.getUint32(phys, true));
	};

	const listInit = (headPhys: number): void => {
		const va = toVa(headPhys);
		writePtr(headPhys, va);
		writePtr(headPhys + lpbOffsets.ptrSize, va);
	};

	const listAppend = (headPhys: number, entryPhys: number): void => {
		const pSize = lpbOffsets.ptrSize;
		const headVa = toVa(headPhys);
		const entryVa = toVa(entryPhys);
		const tailVa = readPtr(headPhys + pSize);
		const tailPhys = toPhys(tailVa);
		writePtr(entryPhys, headVa);
		writePtr(entryPhys + pSize, tailVa);
		writePtr(tailPhys, entryVa);
		writePtr(headPhys + pSize, entryVa);
	};

	const writeAsciiZ = (text: string): bigint => {
		const buf = alloc(text.length + 1, 4);
		for (let i = 0; i < text.length; i++) ram[buf.phys + i] = text.charCodeAt(i) & 0xff;
		return buf.va;
	};

	const writeUnicodeString = (structPhys: number, text: string): void => {
		const byteLen = text.length * 2;
		const maxLen = byteLen + 2;
		const strBuf = alloc(maxLen, 2);
		for (let i = 0; i < text.length; i++) dv.setUint16(strBuf.phys + i * 2, text.charCodeAt(i), true);
		dv.setUint16(structPhys, byteLen, true);
		dv.setUint16(structPhys + 2, maxLen, true);
		writePtr(structPhys + (is64 ? 8 : 4), strBuf.va);
	};

	// 1. Allocate LOADER_PARAMETER_BLOCK and initialize its LIST_ENTRY heads.
	const lpb = alloc(lpbOffsets.totalSize, 16);
	dv.setUint32(lpb.phys + lpbOffsets.osMajorVersion, plan.osMajorVersion >>> 0, true);
	dv.setUint32(lpb.phys + lpbOffsets.osMinorVersion, plan.osMinorVersion >>> 0, true);
	dv.setUint32(lpb.phys + lpbOffsets.length, lpbOffsets.totalSize >>> 0, true);
	dv.setUint32(lpb.phys + lpbOffsets.osLoaderSecurityVersion, 1, true);

	listInit(lpb.phys + lpbOffsets.loadOrderListHead);
	listInit(lpb.phys + lpbOffsets.memoryDescriptorListHead);
	listInit(lpb.phys + lpbOffsets.bootDriverListHead);
	if (lpbOffsets.earlyLaunchListHead !== null) listInit(lpb.phys + lpbOffsets.earlyLaunchListHead);
	if (lpbOffsets.coreDriverListHead !== null) listInit(lpb.phys + lpbOffsets.coreDriverListHead);

	// 2. Populate LoadOrderListHead with KLDR_DATA_TABLE_ENTRY for every loaded module.
	const ldrSize = is64 ? 0xa0 : 0x54;
	for (const mod of modules) {
		const entry = alloc(ldrSize, 16);
		mod.ldrEntryPhys = entry.phys;
		mod.ldrEntryVa = entry.va;
		listAppend(lpb.phys + lpbOffsets.loadOrderListHead, entry.phys);
		if (is64) {
			writePtr(entry.phys + 0x30, mod.vaBase);
			writePtr(entry.phys + 0x38, mod.entryVa);
			dv.setUint32(entry.phys + 0x40, mod.sizeOfImage >>> 0, true);
			writeUnicodeString(entry.phys + 0x48, mod.fullPath);
			writeUnicodeString(entry.phys + 0x58, mod.name);
			dv.setUint32(entry.phys + 0x68, 0x00004000, true); // LDRP_ENTRY_PROCESSED
			dv.setUint16(entry.phys + 0x6c, 1, true);
			listInit(entry.phys + 0x70);
			dv.setUint32(entry.phys + 0x80, mod.checkSum >>> 0, true);
			dv.setUint32(entry.phys + 0x84, mod.timeDateStamp >>> 0, true);
		} else {
			writePtr(entry.phys + 0x18, mod.vaBase);
			writePtr(entry.phys + 0x1c, mod.entryVa);
			dv.setUint32(entry.phys + 0x20, mod.sizeOfImage >>> 0, true);
			writeUnicodeString(entry.phys + 0x24, mod.fullPath);
			writeUnicodeString(entry.phys + 0x2c, mod.name);
			dv.setUint32(entry.phys + 0x34, 0x00004000, true);
			dv.setUint16(entry.phys + 0x38, 1, true);
			listInit(entry.phys + 0x3c);
			dv.setUint32(entry.phys + 0x44, mod.checkSum >>> 0, true);
		}
	}

	// 3. Populate MemoryDescriptorListHead from the E820 map.
	const mdSize = is64 ? 0x28 : 0x14;
	let memoryDescriptorCount = 0;
	for (const e of e820Map) {
		if (e.length === 0n) continue;
		const basePage = e.base >> 12n;
		const pageCount = alignUpBigInt(e.length, BigInt(PAGE_SIZE)) >> 12n;
		const md = alloc(mdSize, 8);
		listAppend(lpb.phys + lpbOffsets.memoryDescriptorListHead, md.phys);
		if (is64) {
			dv.setUint32(md.phys + 0x10, e820TypeToLoaderMemoryType(e.type) >>> 0, true);
			dv.setBigUint64(md.phys + 0x18, basePage, true);
			dv.setBigUint64(md.phys + 0x20, pageCount, true);
		} else {
			dv.setUint32(md.phys + 0x08, e820TypeToLoaderMemoryType(e.type) >>> 0, true);
			dv.setUint32(md.phys + 0x0c, Number(basePage & 0xffffffffn) >>> 0, true);
			dv.setUint32(md.phys + 0x10, Number(pageCount & 0xffffffffn) >>> 0, true);
		}
		memoryDescriptorCount++;
	}

	// 4. Populate BootDriverListHead when boot drivers are supplied.
	const bootDrivers = options.bootDrivers ?? [];
	const bootDriverEntrySize = is64 ? 0x40 : 0x20;
	for (const drv of bootDrivers) {
		const entry = alloc(bootDriverEntrySize, 8);
		listAppend(lpb.phys + lpbOffsets.bootDriverListHead, entry.phys);
		if (is64) {
			writeUnicodeString(entry.phys + 0x10, drv.filePath);
			writeUnicodeString(entry.phys + 0x20, drv.registryPath);
			writePtr(entry.phys + 0x30, drv.module?.ldrEntryVa ?? 0n);
		} else {
			writeUnicodeString(entry.phys + 0x08, drv.filePath);
			writeUnicodeString(entry.phys + 0x10, drv.registryPath);
			writePtr(entry.phys + 0x18, drv.module?.ldrEntryVa ?? 0n);
		}
	}

	// 5. Copy SYSTEM registry hive into page-aligned guest RAM.
	const hiveBuf = alloc(alignUpNumber(Math.max(systemHive.byteLength, PAGE_SIZE), PAGE_SIZE), PAGE_SIZE);
	ram.set(systemHive, hiveBuf.phys);
	dv.setUint32(lpb.phys + lpbOffsets.registryLength, systemHive.byteLength >>> 0, true);
	writePtr(lpb.phys + lpbOffsets.registryBase, hiveBuf.va);

	// 6. Copy NLS tables (c_1252.nls, OEM codepage, l_intl.nls) and write NLS_DATA_BLOCK.
	const ansiBuf = alloc(alignUpNumber(Math.max(nls.ansiCodePage.byteLength, 16), 16), 16);
	ram.set(nls.ansiCodePage, ansiBuf.phys);
	const oemBuf = alloc(alignUpNumber(Math.max(nls.oemCodePage.byteLength, 16), 16), 16);
	ram.set(nls.oemCodePage, oemBuf.phys);
	const uniBuf = alloc(alignUpNumber(Math.max(nls.unicodeCaseTable.byteLength, 16), 16), 16);
	ram.set(nls.unicodeCaseTable, uniBuf.phys);

	const nlsBlock = alloc(lpbOffsets.ptrSize * 3, 8);
	writePtr(nlsBlock.phys, ansiBuf.va);
	writePtr(nlsBlock.phys + lpbOffsets.ptrSize, oemBuf.va);
	writePtr(nlsBlock.phys + lpbOffsets.ptrSize * 2, uniBuf.va);
	writePtr(lpb.phys + lpbOffsets.nlsData, nlsBlock.va);

	// 7. Write ARC and NT boot strings + LoadOptions.
	const arcBoot = options.arcBootDevice ?? 'multi(0)disk(0)rdisk(0)partition(1)';
	const arcHal = options.arcHalDevice ?? arcBoot;
	const ntBootPath = plan.systemRoot.endsWith('\\') ? plan.systemRoot : `${plan.systemRoot}\\`;
	writePtr(lpb.phys + lpbOffsets.arcBootDeviceName, writeAsciiZ(arcBoot));
	writePtr(lpb.phys + lpbOffsets.arcHalDeviceName, writeAsciiZ(arcHal));
	writePtr(lpb.phys + lpbOffsets.ntBootPathName, writeAsciiZ(ntBootPath));
	writePtr(lpb.phys + lpbOffsets.ntHalPathName, writeAsciiZ('\\'));
	writePtr(lpb.phys + lpbOffsets.loadOptions, writeAsciiZ(plan.osLoaderOptions));

	// 8. Allocate ARC_DISK_INFORMATION with an empty DiskSignatures list.
	const arcDiskInfo = alloc(lpbOffsets.ptrSize * 2, 8);
	listInit(arcDiskInfo.phys);
	writePtr(lpb.phys + lpbOffsets.arcDiskInformation, arcDiskInfo.va);

	// 9. Build LOADER_PARAMETER_EXTENSION (Size, OS version, ACPI RSDP, Hyper-V enlightenments).
	const ext = alloc(extensionOffsets.totalSize, 16);
	dv.setUint32(ext.phys + extensionOffsets.size, extensionOffsets.totalSize >>> 0, true);
	dv.setUint32(ext.phys + extensionOffsets.majorVersion, plan.osMajorVersion >>> 0, true);
	dv.setUint32(ext.phys + extensionOffsets.minorVersion, plan.osMinorVersion >>> 0, true);
	dv.setUint32(ext.phys + extensionOffsets.buildNumber, plan.osBuildNumber >>> 0, true);
	dv.setUint32(ext.phys + extensionOffsets.loaderPagesSpanned, Math.ceil(cursor / PAGE_SIZE) >>> 0, true);
	writePtr(ext.phys + extensionOffsets.acpiRsdp, options.acpiRsdpPhys ?? 0n);
	dv.setUint32(ext.phys + extensionOffsets.acpiTableSize, (options.acpiTableSize ?? 0) >>> 0, true);
	dv.setUint32(
		ext.phys + extensionOffsets.hypervisorEnlightenments,
		(options.hypervisorEnlightenments ?? HV_ENLIGHTENMENT_DEFAULT) >>> 0,
		true
	);
	dv.setUint32(ext.phys + extensionOffsets.firmwareType, options.firmwareType === 'bios' ? 1 : 2, true);
	writePtr(lpb.phys + lpbOffsets.extension, ext.va);

	// 10. Allocate KPCR, bootstrap stack, GDT and IDT in guest RAM.
	const kpcr = alloc(PAGE_SIZE, PAGE_SIZE);
	const stackSize = alignUpNumber(options.stackSize ?? 0x6000, PAGE_SIZE);
	const stack = alloc(stackSize, PAGE_SIZE);
	const stackTopVa = (stack.va + BigInt(stackSize - 0x28)) & ~0xfn;
	writePtr(lpb.phys + lpbOffsets.kernelStack, stackTopVa);
	writePtr(lpb.phys + lpbOffsets.prcb, kpcr.va + 0x180n);

	// Write minimal x64/x86 GDT (10 entries, 80 bytes).
	const gdtBuf = alloc(0x80, 16);
	const idtBuf = alloc(PAGE_SIZE, PAGE_SIZE);
	const writeGdt64Entry = (index: number, value: bigint): void => {
		dv.setBigUint64(gdtBuf.phys + index * 8, value, true);
	};
	writeGdt64Entry(0, 0n); // 0x00: null
	writeGdt64Entry(1, 0n); // 0x08: reserved
	writeGdt64Entry(2, 0x00209a0000000000n); // 0x10: KGDT64_R0_CODE (64-bit ring 0 code, L=1)
	writeGdt64Entry(3, 0x0000920000000000n); // 0x18: KGDT64_R0_DATA (ring 0 data)
	writeGdt64Entry(4, 0x00cffb000000ffffn); // 0x20: KGDT64_R3_CMCODE (32-bit ring 3 code)
	writeGdt64Entry(5, 0x00cff3000000ffffn); // 0x28: KGDT64_R3_DATA (ring 3 data)
	writeGdt64Entry(6, 0x0020fb0000000000n); // 0x30: KGDT64_R3_CODE (64-bit ring 3 code)
	writeGdt64Entry(8, 0x0000890000000067n); // 0x40: KGDT64_SYS_TSS (low 8 bytes)
	writeGdt64Entry(9, 0n); // 0x48: KGDT64_SYS_TSS (high 8 bytes)

	const kernelMod = modules.find((m) => m.name.toLowerCase() === 'ntoskrnl.exe') ?? modules[0];
	const entryRip = kernelMod ? kernelMod.entryVa : 0n;

	const cpuState: InitialCpuState64 = {
		arch: plan.arch,
		cr0: CR0_LONG_MODE,
		cr3: BigInt(options.cr3Phys >>> 0),
		cr4: CR4_LONG_MODE,
		efer: is64 ? EFER_SCE | EFER_LME | EFER_LMA | EFER_NXE : EFER_NXE,
		rip: entryRip,
		rcx: lpb.va,
		rsp: stackTopVa,
		rflags: 0x00000002n,
		cs: is64 ? 0x0010 : 0x0008,
		ds: is64 ? 0x0018 : 0x0010,
		es: is64 ? 0x0018 : 0x0010,
		fs: is64 ? 0x0000 : 0x0030,
		gs: 0x0000,
		ss: is64 ? 0x0018 : 0x0010,
		gsBase: kpcr.va,
		kernelGsBase: 0n,
		gdt: {
			baseVa: gdtBuf.va,
			basePhys: gdtBuf.phys,
			limit: 0x57,
			codeSelector: 0x0010,
			dataSelector: 0x0018,
			userCode32Selector: 0x0023,
			userDataSelector: 0x002b,
			userCode64Selector: 0x0033,
			tssSelector: 0x0040,
		},
		idtBaseVa: idtBuf.va,
		idtLimit: 0x0fff,
	};

	return {
		lpbPhys: lpb.phys,
		lpbVa: lpb.va,
		extensionPhys: ext.phys,
		extensionVa: ext.va,
		registryPhys: hiveBuf.phys,
		registryVa: hiveBuf.va,
		registryLength: systemHive.byteLength,
		nlsBlockPhys: nlsBlock.phys,
		nlsBlockVa: nlsBlock.va,
		ansiNlsVa: ansiBuf.va,
		oemNlsVa: oemBuf.va,
		unicodeNlsVa: uniBuf.va,
		kpcrPhys: kpcr.phys,
		kpcrVa: kpcr.va,
		stackTopVa,
		lpbOffsets,
		extensionOffsets,
		memoryDescriptorCount,
		loadOrderModuleCount: modules.length,
		bootDriverCount: bootDrivers.length,
		nextFreePhys: alignUpNumber(cursor, PAGE_SIZE),
		cpuState,
	};
}
