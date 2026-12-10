// Windows NT kernel, PE32/PE32+, Object Manager, and Registry types for vibeOS LiberNT.

export const NtStatus = {
	STATUS_SUCCESS: 0x00000000,
	STATUS_PENDING: 0x00000103,
	STATUS_BUFFER_OVERFLOW: 0x80000005,
	STATUS_NO_MORE_FILES: 0x80000006,
	STATUS_UNSUCCESSFUL: 0xc0000001,
	STATUS_NOT_IMPLEMENTED: 0xc0000002,
	STATUS_INVALID_HANDLE: 0xc0000008,
	STATUS_INVALID_PARAMETER: 0xc000000d,
	STATUS_NO_SUCH_FILE: 0xc000000f,
	STATUS_END_OF_FILE: 0xc0000011,
	STATUS_ACCESS_DENIED: 0xc0000022,
	STATUS_OBJECT_NAME_INVALID: 0xc0000033,
	STATUS_OBJECT_NAME_NOT_FOUND: 0xc0000034,
	STATUS_OBJECT_NAME_COLLISION: 0xc0000035,
	STATUS_OBJECT_PATH_NOT_FOUND: 0xc000003a,
	STATUS_SHARING_VIOLATION: 0xc0000043,
	STATUS_INVALID_IMAGE_FORMAT: 0xc000007b,
	STATUS_FILE_IS_A_DIRECTORY: 0xc00000ba,
	STATUS_DIRECTORY_NOT_EMPTY: 0xc0000101,
	STATUS_NOT_A_DIRECTORY: 0xc0000103,
	STATUS_KEY_DELETED: 0xc000017c,
} as const;

export type NtStatusCode = (typeof NtStatus)[keyof typeof NtStatus];

export function ntSuccess(status: number): boolean {
	return (status >>> 0) < 0x80000000;
}

const STATUS_NAMES = new Map<number, string>(
	Object.entries(NtStatus).map(([k, v]) => [v, k]),
);

export function ntStatusName(status: number): string {
	return STATUS_NAMES.get(status >>> 0) ?? `0x${(status >>> 0).toString(16).padStart(8, '0')}`;
}

export type NtHandle = number;
export const INVALID_HANDLE_VALUE: NtHandle = -1;

export type NtObjectType =
	| 'File'
	| 'Directory'
	| 'Key'
	| 'Process'
	| 'Thread'
	| 'Section'
	| 'Event';

export const NtFileDisposition = {
	FILE_SUPERSEDE: 0,
	FILE_OPEN: 1,
	FILE_CREATE: 2,
	FILE_OPEN_IF: 3,
	FILE_OVERWRITE: 4,
	FILE_OVERWRITE_IF: 5,
} as const;

export type NtFileDispositionValue = (typeof NtFileDisposition)[keyof typeof NtFileDisposition];

export const NtAccessMask = {
	FILE_READ_DATA: 0x00000001,
	FILE_WRITE_DATA: 0x00000002,
	FILE_APPEND_DATA: 0x00000004,
	DELETE: 0x00010000,
	SYNCHRONIZE: 0x00100000,
	KEY_QUERY_VALUE: 0x0001,
	KEY_SET_VALUE: 0x0002,
	KEY_CREATE_SUB_KEY: 0x0004,
	KEY_ENUMERATE_SUB_KEYS: 0x0008,
	KEY_READ: 0x00020019,
	KEY_WRITE: 0x00020006,
	KEY_ALL_ACCESS: 0x000f003f,
	GENERIC_ALL: 0x10000000,
	GENERIC_EXECUTE: 0x20000000,
	GENERIC_WRITE: 0x40000000,
	GENERIC_READ: 0x80000000,
} as const;

export const FileAttributes = {
	FILE_ATTRIBUTE_READONLY: 0x00000001,
	FILE_ATTRIBUTE_HIDDEN: 0x00000002,
	FILE_ATTRIBUTE_SYSTEM: 0x00000004,
	FILE_ATTRIBUTE_DIRECTORY: 0x00000010,
	FILE_ATTRIBUTE_ARCHIVE: 0x00000020,
	FILE_ATTRIBUTE_NORMAL: 0x00000080,
} as const;

export interface NtDirectoryEntry {
	name: string;
	isDirectory: boolean;
	size: number;
	mtimeMs: number;
	attributes: number;
}

export const RegValueType = {
	REG_NONE: 0,
	REG_SZ: 1,
	REG_EXPAND_SZ: 2,
	REG_BINARY: 3,
	REG_DWORD: 4,
	REG_MULTI_SZ: 7,
	REG_QWORD: 11,
} as const;

export type RegValueTypeCode = (typeof RegValueType)[keyof typeof RegValueType];

export type RegHiveName = 'HKLM' | 'HKCU' | 'HKCR' | 'HKU';

export type RegValue =
	| { type: typeof RegValueType.REG_NONE; data: Uint8Array }
	| { type: typeof RegValueType.REG_SZ; data: string }
	| { type: typeof RegValueType.REG_EXPAND_SZ; data: string }
	| { type: typeof RegValueType.REG_BINARY; data: Uint8Array }
	| { type: typeof RegValueType.REG_DWORD; data: number }
	| { type: typeof RegValueType.REG_MULTI_SZ; data: string[] }
	| { type: typeof RegValueType.REG_QWORD; data: bigint };

export const PeMachine = {
	UNKNOWN: 0x0000,
	I386: 0x014c,
	ARM: 0x01c0,
	AMD64: 0x8664,
	ARM64: 0xaa64,
	RISCV64: 0x5064,
} as const;

export const PeSubsystem = {
	UNKNOWN: 0,
	NATIVE: 1,
	WINDOWS_GUI: 2,
	WINDOWS_CUI: 3,
	POSIX_CUI: 7,
	WINDOWS_CE_GUI: 9,
	EFI_APPLICATION: 10,
} as const;

export interface PeDataDirectory {
	virtualAddress: number;
	size: number;
}

export interface PeSection {
	name: string;
	virtualSize: number;
	virtualAddress: number;
	sizeOfRawData: number;
	pointerToRawData: number;
	characteristics: number;
}

export interface PeImportDescriptor {
	dllName: string;
	functions: string[];
}

export interface PeImageInfo {
	eLfanew: number;
	machine: number;
	machineName: string;
	numberOfSections: number;
	timeDateStamp: number;
	characteristics: number;
	isDll: boolean;
	isExecutable: boolean;
	isPe32Plus: boolean;
	entryPointRva: number;
	imageBase: bigint;
	sectionAlignment: number;
	fileAlignment: number;
	majorOsVersion: number;
	minorOsVersion: number;
	sizeOfImage: number;
	sizeOfHeaders: number;
	subsystem: number;
	subsystemName: string;
	dllCharacteristics: number;
	dataDirectories: PeDataDirectory[];
	sections: PeSection[];
	imports: PeImportDescriptor[];
}

export type WindowsVersionKey = 'win11' | 'win10' | 'win7' | 'winxp';

export interface WindowsVersionProfile {
	key: WindowsVersionKey;
	productName: string;
	currentVersion: string;
	majorVersion: number;
	minorVersion: number;
	buildNumber: string;
	csdVersion: string;
	editionId: string;
	releaseId: string;
}

export const WINDOWS_VERSION_PROFILES: Record<WindowsVersionKey, WindowsVersionProfile> = {
	win11: {
		key: 'win11',
		productName: 'LiberNT 11 Pro (vibeOS NT)',
		currentVersion: '10.0',
		majorVersion: 10,
		minorVersion: 0,
		buildNumber: '26100',
		csdVersion: '',
		editionId: 'Professional',
		releaseId: '24H2',
	},
	win10: {
		key: 'win10',
		productName: 'LiberNT 10 Pro (vibeOS NT)',
		currentVersion: '10.0',
		majorVersion: 10,
		minorVersion: 0,
		buildNumber: '19045',
		csdVersion: '',
		editionId: 'Professional',
		releaseId: '22H2',
	},
	win7: {
		key: 'win7',
		productName: 'Windows 7 Ultimate (LiberNT)',
		currentVersion: '6.1',
		majorVersion: 6,
		minorVersion: 1,
		buildNumber: '7601',
		csdVersion: 'Service Pack 1',
		editionId: 'Ultimate',
		releaseId: 'SP1',
	},
	winxp: {
		key: 'winxp',
		productName: 'Windows XP Professional (LiberNT)',
		currentVersion: '5.1',
		majorVersion: 5,
		minorVersion: 1,
		buildNumber: '2600',
		csdVersion: 'Service Pack 3',
		editionId: 'Professional',
		releaseId: 'SP3',
	},
};

export interface UnkernelRuntimeInfo {
	unkernelVersion: string;
	assetsPresentInRepo: boolean;
	wasmUrl: string;
	sdkUrl: string;
	ntKernelWasmBuilt: boolean;
	mode: 'nt-compat-ts';
	detail: string;
}

export interface NtSystemInfo {
	osName: string;
	productName: string;
	version: string;
	buildNumber: string;
	architecture: string;
	processorCount: number;
	systemRoot: string;
	winePrefix: string;
	unkernel: UnkernelRuntimeInfo;
}

export interface NtProcessRecord {
	pid: number;
	parentPid: number;
	imageName: string;
	commandLine: string;
	sessionName: string;
	sessionId: number;
	memUsageKb: number;
	exitCode: number | null;
	startedAt: number;
}

export interface NtFsStat {
	isFile: boolean;
	isDirectory: boolean;
	size: number;
	mtimeMs: number;
}

export interface NtFsLike {
	readFile(path: string): Promise<string>;
	writeFile(path: string, data: string): Promise<void>;
	readFileBytes(path: string): Promise<Uint8Array>;
	writeFileBytes(path: string, data: Uint8Array): Promise<void>;
	readdir(path: string): Promise<string[]>;
	mkdir(path: string, opts?: { recursive?: boolean }): Promise<void>;
	rm(path: string, opts?: { recursive?: boolean }): Promise<void>;
	exists(path: string): Promise<boolean>;
	stat(path: string): Promise<NtFsStat>;
	rename(from: string, to: string): Promise<void>;
}

export interface NtIoStreams {
	write(text: string): Promise<void>;
	error(text: string): Promise<void>;
	readLine?(): Promise<string | null>;
	launchDesktopApp?(appName: string, args?: string[]): Promise<boolean>;
	cwdPosix: string;
	env: Record<string, string>;
}
