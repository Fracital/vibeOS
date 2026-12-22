// LiberNT / Wine / Proton extended Win32 & NT system DLL HLE pack.
// Implements ntdll.dll, ole32.dll, oleaut32.dll, shlwapi.dll, version.dll,
// uxtheme.dll, imm32.dll, crypt32.dll, bcrypt.dll, psapi.dll, dbghelp.dll,
// iphlpapi.dll, powrprof.dll, setupapi.dll, wtsapi32.dll, and the Supermium /
// ANGLE / Chromium 3D & composition DLLs via win3d.ts (dxgi, libEGL, libGLESv2,
// d2d1, dwrite, dwmapi, shcore, vulkan-1).

import type { NtKernel } from '../ntoskrnl';
import type { InprocServerActivator } from '../com/inprocServer';
import {
	FileAttributes,
	NtAccessMask,
	NtFileDisposition,
	NtStatus,
	RegValueType,
	WINDOWS_VERSION_PROFILES,
	ntSuccess,
	type NtFileDispositionValue,
	type RegValue,
} from '../types';
import type { X86Cpu } from './cpu';
import { GuestMemory, PAGE_READWRITE, PEB_ADDR } from './memory';
import type { HleImportRegistry } from './peLoader';
import { Win3dEngine, type Win3dEngineOptions } from './win3d';
import { registerDropTarget, revokeDropTarget } from './coverageOle32';

export type ReadArgFn = (cpu: X86Cpu, index: number) => number;
export type ReturnStdcallFn = (cpu: X86Cpu, retVal: number, argCount: number) => void;
export type ReturnCdeclFn = (cpu: X86Cpu, retVal: number) => void;

export interface LiveWin32ProcessInfo {
	pid: number;
	parentPid: number;
	sessionId: number;
	imageName: string;
	windowTitle: string;
	workingSetBytes: number;
	cpuMs: number;
	startedAt: number;
	handleCount?: number;
	threadCount?: number;
	basePriority?: number;
}

export interface LiveWin32NetworkStats {
	inOctets: number;
	outOctets: number;
	inUcastPkts: number;
	outUcastPkts: number;
	speedBps?: number;
}

export interface LiveWin32StorageStats {
	quotaBytes: number;
	usageBytes: number;
}

export interface LiberNtSystemProvider {
	listProcesses(): LiveWin32ProcessInfo[];
	terminateProcess?(pid: number): boolean;
	getNetworkStats?(): LiveWin32NetworkStats;
	getStorageStats?(): LiveWin32StorageStats;
}

const STATUS_SUCCESS = NtStatus.STATUS_SUCCESS;
const STATUS_BUFFER_OVERFLOW = NtStatus.STATUS_BUFFER_OVERFLOW;
const STATUS_INFO_LENGTH_MISMATCH = 0xc000_0004;
const STATUS_NO_MORE_ENTRIES = 0x8000_001a;
const STATUS_UNSUCCESSFUL = NtStatus.STATUS_UNSUCCESSFUL;
const STATUS_NOT_IMPLEMENTED = NtStatus.STATUS_NOT_IMPLEMENTED;
const STATUS_INVALID_HANDLE = NtStatus.STATUS_INVALID_HANDLE;
const STATUS_INVALID_PARAMETER = NtStatus.STATUS_INVALID_PARAMETER;
const STATUS_NO_MEMORY = 0xc000_0017;
const STATUS_BUFFER_TOO_SMALL = 0xc000_0023;
const STATUS_OBJECT_NAME_NOT_FOUND = NtStatus.STATUS_OBJECT_NAME_NOT_FOUND;

const S_OK = 0x0000_0000;
const S_FALSE = 0x0000_0001;
const E_FAIL = 0x8000_4005;
const E_NOINTERFACE = 0x8000_4002;
const E_INVALIDARG = 0x8007_0057;
const E_OUTOFMEMORY = 0x8007_000e;
const CLASS_E_CLASSNOTAVAILABLE = 0x8004_0111;
const REGDB_E_CLASSNOTREG = 0x8004_0154;

const ERROR_SUCCESS = 0;
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_BUFFER_OVERFLOW = 111;
const ERROR_INSUFFICIENT_BUFFER = 122;
const ERROR_MORE_DATA = 234;
const ERROR_NO_DATA = 232;

const HKEY_CLASSES_ROOT = 0x8000_0000;
const HKEY_CURRENT_USER = 0x8000_0001;
const HKEY_LOCAL_MACHINE = 0x8000_0002;
const HKEY_USERS = 0x8000_0003;

// FILETIME epoch offset: 100ns ticks between 1601-01-01 and 1970-01-01.
const FILETIME_EPOCH_DIFF = 116444736000000000n;

interface BCryptAlgEntry {
	algId: string;
}

interface BCryptHashEntry {
	algId: string;
	chunks: Uint8Array[];
}

interface ImmContextState {
	open: boolean;
}

type DxDiagPropValue = string | number | boolean;

interface DxDiagNode {
	name: string;
	props: Map<string, DxDiagPropValue>;
	children: DxDiagNode[];
}

function buildDxDiagTree(): DxDiagNode {
	const makeNode = (
		name: string,
		props: Record<string, DxDiagPropValue> = {},
		children: DxDiagNode[] = [],
	): DxDiagNode => ({
		name,
		props: new Map(Object.entries(props)),
		children,
	});

	const nowStr = new Date().toLocaleString('en-US');

	const sysInfo = makeNode('DxDiag_SystemInfo', {
		szTimeEnglish: nowStr,
		szTimeLocalized: nowStr,
		szMachineName: 'VIBEOS-XP',
		szMachineNameLocalized: 'VIBEOS-XP',
		szMachineNameEnglish: 'VIBEOS-XP',
		szOSExLocalized: 'Microsoft Windows XP Professional (5.1, Build 2600) Service Pack 3',
		szOSEnglish: 'Windows XP Professional (5.1, Build 2600)',
		szOSExLongLocalized: 'Microsoft Windows XP Professional (5.1, Build 2600) Service Pack 3',
		szLanguagesLocalized: 'English (Regional Setting: English)',
		szLanguagesEnglish: 'English (Regional Setting: English)',
		szSystemManufacturerEnglish: 'vibeOS',
		szSystemModelEnglish: 'vibeOS x86 HLE Workstation',
		szBIOSEnglish: 'vibeOS Virtual BIOS 1.0',
		szProcessorEnglish: 'Intel Pentium 4 3.00GHz (x86 HLE)',
		szPhysicalMemoryEnglish: '512MB RAM',
		ullPhysicalMemory: '536870912',
		ullUsedPageFile: '134217728',
		ullAvailPageFile: '939524096',
		szPageFileLocalized: '128MB used, 896MB available',
		szPageFileEnglish: '128MB used, 896MB available',
		szWindowsDir: 'C:\\WINDOWS',
		szDirectXVersionLongEnglish: 'DirectX 9.0c (4.09.0000.0904)',
		szDirectXVersionEnglish: 'DirectX 9.0c',
		szSetupParamEnglish: 'Not found',
		szDxDiagVersion: '5.03.2600.5512',
		dwDirectXVersionMajor: 9,
		dwDirectXVersionMinor: 0,
		szDirectXVersionLetter: 'c',
		bDebug: false,
		bNECPC98: false,
		dwOSMajorVersion: 5,
		dwOSMinorVersion: 1,
		dwOSBuildNumber: 2600,
		dwOSPlatformID: 2,
		dwPhysicalMemoryMB: 512,
	});

	const display0 = makeNode('0', {
		szDescription: 'vibeOS Virtual SVGA 3D Adapter',
		szManufacturer: 'vibeOS',
		szChipType: 'vibeOS HLE GPU',
		szDACType: 'Internal RAMDAC',
		szDeviceKey: 'Enum\\PCI\\VEN_15AD&DEV_0405',
		szKeyDeviceID: 'Enum\\PCI\\VEN_15AD&DEV_0405',
		szKeyDeviceKey: '0000',
		szDisplayMemoryLocalized: '256.0 MB',
		szDisplayMemoryEnglish: '256.0 MB',
		szDisplayModeLocalized: '1024 x 768 (32 bit) (60Hz)',
		szDisplayModeEnglish: '1024 x 768 (32 bit) (60Hz)',
		dwWidth: 1024,
		dwHeight: 768,
		dwBpp: 32,
		dwRefreshRate: 60,
		szMonitorName: 'vibeOS Virtual Monitor',
		szMonitorMaxRes: '1920,1080',
		szDriverName: 'vibeos_d3d.dll',
		szDriverVersion: '6.14.0010.0001',
		szDriverAttributes: 'Final Retail',
		szDriverLanguageEnglish: 'English',
		szDriverLanguageLocalized: 'English',
		szDriverDateEnglish: '12/1/2026 00:00:00',
		szDriverDateLocalized: '12/1/2026 00:00:00',
		lDriverSize: 524288,
		szMiniVdd: 'vibeos_vdd.sys',
		szMiniVddDate: '12/1/2026 00:00:00',
		lMiniVddSize: 65536,
		szVdd: 'n/a',
		bCanRenderWindow: true,
		bDriverBeta: false,
		bDriverDebug: false,
		bDriverSigned: true,
		bDriverSignedValid: true,
		szDDIVersionEnglish: '9 (or higher)',
		szDDIVersionLocalized: '9 (or higher)',
		bDDAccelerationEnabled: true,
		b3DAccelerationEnabled: true,
		bAGPEnabled: true,
		bDDAccelerationExists: true,
		b3DAccelerationExists: true,
		bAGPExists: true,
		szDDStatusEnglish: 'Enabled',
		szDDStatusLocalized: 'Enabled',
		szD3DStatusEnglish: 'Enabled',
		szD3DStatusLocalized: 'Enabled',
		szAGPStatusEnglish: 'Enabled',
		szAGPStatusLocalized: 'Enabled',
		szNotesLocalized: 'No problems found.',
		szNotesEnglish: 'No problems found.',
	}, [
		makeNode('DXVADeinterlaceCaps', {}, []),
	]);

	const sound0 = makeNode('0', {
		szDescription: 'vibeOS WebAudio Output',
		szHardwareID: 'VIBEOS\\AUDIO0',
		szManufacturerID: '1',
		szProductID: '1',
		szType: 'WDM',
		szDriverName: 'vibeos_audio.sys',
		szDriverVersion: '5.01.2600.0000',
		szDriverAttributes: 'Final Retail',
		szDriverLanguageEnglish: 'English',
		szDriverLanguageLocalized: 'English',
		szDriverDateEnglish: '12/1/2026 00:00:00',
		szDriverDateLocalized: '12/1/2026 00:00:00',
		lDriverSize: 131072,
		bDriverBeta: false,
		bDriverDebug: false,
		bDriverSigned: true,
		bDriverSignedValid: true,
		bDefaultSoundPlayback: true,
		bDefaultVoicePlayback: true,
		szNotesLocalized: 'No problems found.',
		szNotesEnglish: 'No problems found.',
	});

	const inputDevices = makeNode('DxDiag_DirectInputDevices', {}, [
		makeNode('0', {
			szInstanceName: 'vibeOS Virtual Keyboard',
			bAttached: true,
			dwVendorID: 0,
			dwProductID: 0,
		}),
		makeNode('1', {
			szInstanceName: 'vibeOS Virtual Mouse',
			bAttached: true,
			dwVendorID: 0,
			dwProductID: 0,
		}),
	]);

	const musicPorts = [
		makeNode('0', {
			szDescription: 'Microsoft Synthesizer',
			bSoftware: true,
			bKernelMode: false,
			bUsesDLS: true,
			bExternal: false,
			bDefaultPort: true,
			bOutputPort: true,
			dwMaxAudioChannels: 1000,
			dwMaxChannelGroups: 1000,
		}),
	];

	const dxFiles = [
		{ name: 'ddraw.dll', ver: '5.03.2600.5512', size: 279552 },
		{ name: 'd3d8.dll', ver: '5.03.2600.5512', size: 1179648 },
		{ name: 'd3d9.dll', ver: '5.03.2600.5512', size: 1689088 },
		{ name: 'dsound.dll', ver: '5.03.2600.5512', size: 367616 },
		{ name: 'dinput8.dll', ver: '5.03.2600.5512', size: 181760 },
		{ name: 'dmusic.dll', ver: '5.03.2600.5512', size: 104448 },
		{ name: 'dplayx.dll', ver: '5.03.2600.5512', size: 229888 },
		{ name: 'quartz.dll', ver: '6.05.2600.5512', size: 1291776 },
		{ name: 'dxdiagn.dll', ver: '5.03.2600.5512', size: 2113536 },
	].map((f, idx) =>
		makeNode(String(idx), {
			szName: f.name,
			szVersion: f.ver,
			szAttributes: 'Final Retail',
			szLanguageEnglish: 'English',
			szLanguageLocalized: 'English',
			szDatestampEnglish: '4/14/2008 00:12:00',
			szDatestampLocalized: '4/14/2008 00:12:00',
			lNumBytes: f.size,
			bBeta: false,
			bDebug: false,
			bExists: true,
			bProblem: false,
			bSigned: true,
			bSignedValid: true,
		}),
	);

	const dplaySps = makeNode('DxDiag_DirectPlaySPs', {}, [
		makeNode('0', {
			szNameLocalized: 'DirectPlay8 TCP/IP Service Provider',
			szNameEnglish: 'DirectPlay8 TCP/IP Service Provider',
			szFile: 'dpnet.dll',
			szVersionLocalized: '5.03.2600.5512',
			szVersionEnglish: '5.03.2600.5512',
			bRegistryOK: true,
			bFileMissing: false,
			szGuid: '{EBFE7BA0-628D-11D2-AE0F-006097B01411}',
		}),
	]);

	const sysDevices = makeNode('DxDiag_SystemDevices', {}, [
		makeNode('0', {
			szDescription: 'vibeOS Virtual SVGA 3D Adapter',
			szDeviceID: 'PCI\\VEN_15AD&DEV_0405&SUBSYS_040515AD&REV_00',
		}, [
			makeNode('Drivers', {}, [
				makeNode('0', {
					szPath: 'C:\\WINDOWS\\system32\\drivers\\vibeos_vdd.sys',
					szVersion: '6.14.0010.0001',
					szAttributes: 'Final Retail',
					szLanguageEnglish: 'English',
					szDatestampEnglish: '12/1/2026 00:00:00',
					lNumBytes: 65536,
					bSigned: true,
					bSignedValid: true,
				}),
			]),
		]),
		makeNode('1', {
			szDescription: 'vibeOS WebAudio Output',
			szDeviceID: 'VIBEOS\\AUDIO0',
		}, [
			makeNode('Drivers', {}, [
				makeNode('0', {
					szPath: 'C:\\WINDOWS\\system32\\drivers\\vibeos_audio.sys',
					szVersion: '5.01.2600.0000',
					szAttributes: 'Final Retail',
					szLanguageEnglish: 'English',
					szDatestampEnglish: '12/1/2026 00:00:00',
					lNumBytes: 131072,
					bSigned: true,
					bSignedValid: true,
				}),
			]),
		]),
		makeNode('2', {
			szDescription: 'vibeOS Virtual Ethernet Adapter',
			szDeviceID: 'PCI\\VEN_1AF4&DEV_1000&SUBSYS_00011AF4&REV_00',
		}, [
			makeNode('Drivers', {}, [
				makeNode('0', {
					szPath: 'C:\\WINDOWS\\system32\\drivers\\vibeos_net.sys',
					szVersion: '5.01.2600.0000',
					szAttributes: 'Final Retail',
					szLanguageEnglish: 'English',
					szDatestampEnglish: '12/1/2026 00:00:00',
					lNumBytes: 98304,
					bSigned: true,
					bSignedValid: true,
				}),
			]),
		]),
	]);

	return makeNode('root', {}, [
		sysInfo,
		makeNode('DxDiag_DisplayDevices', {}, [display0]),
		makeNode('DxDiag_DirectSound', {}, [
			makeNode('DxDiag_SoundDevices', {}, [sound0]),
			makeNode('DxDiag_SoundCaptureDevices', {}, []),
		]),
		makeNode('DxDiag_DirectMusic', {
			bDMusicInstalled: true,
			szGMFilePath: 'C:\\WINDOWS\\system32\\drivers\\gm.dls',
			szGMFileVersion: '1.00.0016.0002',
			szNotesLocalized: 'No problems found.',
			szNotesEnglish: 'No problems found.',
		}, [
			makeNode('DxDiag_DirectMusicPorts', {}, musicPorts),
			makeNode('DxDiag_MusicPorts', {}, musicPorts),
		]),
		makeNode('DxDiag_DirectInput', {
			szNotesLocalized: 'No problems found.',
			szNotesEnglish: 'No problems found.',
		}, [
			inputDevices,
			makeNode('DxDiag_DirectInputGameports', {}, []),
			makeNode('DxDiag_DirectInputUSBRoot', {}, []),
			makeNode('DxDiag_DirectInputPS2Devices', {}, []),
			makeNode('DxDiag_DirectInputPollDevices', {}, []),
		]),
		makeNode('DxDiag_DirectPlay', {
			szNotesLocalized: 'No problems found.',
			szNotesEnglish: 'No problems found.',
		}, [
			dplaySps,
			makeNode('DxDiag_DirectPlayApps', {}, []),
			makeNode('DxDiag_DirectPlayVoiceCodecs', {}, []),
			makeNode('DxDiag_DirectPlayAdapters', {}, []),
		]),
		makeNode('DxDiag_DirectShowFilters', {}, []),
		makeNode('DxDiag_DirectXFiles', {
			szNotesLocalized: 'No problems found.',
			szNotesEnglish: 'No problems found.',
		}, dxFiles),
		makeNode('DxDiag_SystemFiles', {}, dxFiles),
		sysDevices,
		makeNode('DxDiag_LogicalDisks', {}, []),
	]);
}

function isClsidDxDiagProvider(mem: GuestMemory, ptr: number): boolean {
	if (ptr === 0) return false;
	// CLSID_DxDiagProvider = {A65B8071-3BFE-4213-9A5B-491DA4461CA7}
	return (
		(mem.readU32(ptr) >>> 0) === 0xa65b_8071 &&
		mem.readU16(ptr + 4) === 0x3bfe &&
		mem.readU16(ptr + 6) === 0x4213 &&
		mem.readU8(ptr + 8) === 0x9a &&
		mem.readU8(ptr + 9) === 0x5b &&
		mem.readU8(ptr + 10) === 0x49 &&
		mem.readU8(ptr + 11) === 0x1d &&
		mem.readU8(ptr + 12) === 0xa4 &&
		mem.readU8(ptr + 13) === 0x46 &&
		mem.readU8(ptr + 14) === 0x1c &&
		mem.readU8(ptr + 15) === 0xa7
	);
}

function isClsidRebarBandSite(mem: GuestMemory, ptr: number): boolean {
	if (ptr === 0) return false;
	// CLSID_RebarBandSite = {ECD4FC4D-521C-11D0-B792-00A0C90312E1}
	return (
		(mem.readU32(ptr) >>> 0) === 0xecd4_fc4d &&
		mem.readU16(ptr + 4) === 0x521c &&
		mem.readU16(ptr + 6) === 0x11d0 &&
		mem.readU8(ptr + 8) === 0xb7 &&
		mem.readU8(ptr + 9) === 0x92 &&
		mem.readU8(ptr + 10) === 0x00 &&
		mem.readU8(ptr + 11) === 0xa0 &&
		mem.readU8(ptr + 12) === 0xc9 &&
		mem.readU8(ptr + 13) === 0x03 &&
		mem.readU8(ptr + 14) === 0x12 &&
		mem.readU8(ptr + 15) === 0xe1
	);
}

function isClsidBandSiteMenu(mem: GuestMemory, ptr: number): boolean {
	if (ptr === 0) return false;
	// CLSID_BandSiteMenu = {ECD4FC4E-521C-11D0-B792-00A0C90312E1}
	return (
		(mem.readU32(ptr) >>> 0) === 0xecd4_fc4e &&
		mem.readU16(ptr + 4) === 0x521c &&
		mem.readU16(ptr + 6) === 0x11d0 &&
		mem.readU8(ptr + 8) === 0xb7 &&
		mem.readU8(ptr + 9) === 0x92 &&
		mem.readU8(ptr + 10) === 0x00 &&
		mem.readU8(ptr + 11) === 0xa0 &&
		mem.readU8(ptr + 12) === 0xc9 &&
		mem.readU8(ptr + 13) === 0x03 &&
		mem.readU8(ptr + 14) === 0x12 &&
		mem.readU8(ptr + 15) === 0xe1
	);
}

function isClsidShellDesktop(mem: GuestMemory, ptr: number): boolean {
	if (ptr === 0) return false;
	// CLSID_ShellDesktop = {00021400-0000-0000-C000-000000000046}
	return (
		(mem.readU32(ptr) >>> 0) === 0x0002_1400 &&
		mem.readU16(ptr + 4) === 0x0000 &&
		mem.readU16(ptr + 6) === 0x0000 &&
		mem.readU8(ptr + 8) === 0xc0 &&
		mem.readU8(ptr + 9) === 0x00 &&
		mem.readU8(ptr + 10) === 0x00 &&
		mem.readU8(ptr + 11) === 0x00 &&
		mem.readU8(ptr + 12) === 0x00 &&
		mem.readU8(ptr + 13) === 0x00 &&
		mem.readU8(ptr + 14) === 0x00 &&
		mem.readU8(ptr + 15) === 0x46
	);
}

interface NtFileObjectLike {
	posixPath: string;
	winPath: string;
	isDirectory: boolean;
	position: number;
}

interface NtKeyObjectLike {
	keyPath: string;
}

function normalizeDllName(dll: string): string {
	const lower = dll.trim().toLowerCase();
	return lower.endsWith('.dll') ? lower.slice(0, -4) : lower;
}

function fillCryptoRandom(buf: Uint8Array): void {
	const g = globalThis as unknown as { crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } };
	if (g.crypto?.getRandomValues) {
		const chunkMax = 65536;
		for (let offset = 0; offset < buf.length; offset += chunkMax) {
			const slice = buf.subarray(offset, Math.min(buf.length, offset + chunkMax));
			g.crypto.getRandomValues(slice);
		}
		return;
	}
	for (let i = 0; i < buf.length; i++) {
		buf[i] = (Math.random() * 256) | 0;
	}
}

function readUnicodeStringStruct(mem: GuestMemory, ptr: number): string {
	if (ptr === 0) return '';
	const byteLen = mem.readU16(ptr);
	const bufPtr = mem.readU32(ptr + 4);
	if (bufPtr === 0 || byteLen === 0) return '';
	const charCount = byteLen >>> 1;
	let out = '';
	for (let i = 0; i < charCount; i++) {
		out += String.fromCharCode(mem.readU16(bufPtr + i * 2));
	}
	return out;
}

function readAnsiStringStruct(mem: GuestMemory, ptr: number): string {
	if (ptr === 0) return '';
	const byteLen = mem.readU16(ptr);
	const bufPtr = mem.readU32(ptr + 4);
	if (bufPtr === 0 || byteLen === 0) return '';
	const bytes = mem.readBytes(bufPtr, byteLen);
	let out = '';
	for (let i = 0; i < bytes.length; i++) {
		out += String.fromCharCode(bytes[i]);
	}
	return out;
}

function encodeUtf16Le(str: string, includeNull = false): Uint8Array {
	const totalChars = str.length + (includeNull ? 1 : 0);
	const out = new Uint8Array(totalChars * 2);
	const view = new DataView(out.buffer);
	for (let i = 0; i < str.length; i++) {
		view.setUint16(i * 2, str.charCodeAt(i) & 0xffff, true);
	}
	if (includeNull) {
		view.setUint16(str.length * 2, 0, true);
	}
	return out;
}

function encodeAscii(str: string, includeNull = false): Uint8Array {
	const out = new Uint8Array(str.length + (includeNull ? 1 : 0));
	for (let i = 0; i < str.length; i++) {
		out[i] = str.charCodeAt(i) & 0xff;
	}
	if (includeNull) out[str.length] = 0;
	return out;
}

function stripNtPathPrefix(raw: string): string {
	let s = raw;
	if (s.startsWith('\\??\\')) s = s.slice(4);
	else if (s.toLowerCase().startsWith('\\dosdevices\\')) s = s.slice(12);
	return s;
}

function normalizeNtRegistryPath(raw: string, rootKeyPath?: string): string {
	let p = raw.trim();
	const lower = p.toLowerCase();
	if (lower.startsWith('\\registry\\machine\\')) {
		return 'HKLM\\' + p.slice('\\registry\\machine\\'.length);
	}
	if (lower === '\\registry\\machine') return 'HKLM';
	if (lower.startsWith('\\registry\\user\\')) {
		return 'HKU\\' + p.slice('\\registry\\user\\'.length);
	}
	if (lower === '\\registry\\user') return 'HKU';
	if (rootKeyPath) {
		if (!p) return rootKeyPath;
		return `${rootKeyPath}\\${p.replace(/^\\+/, '')}`;
	}
	return p;
}

// key handles advapi32's RegOpenKeyEx/RegCreateKeyEx hand out (Win32HleSubsystem keeps
// them apart from the NT object handles); shell32 passes them to SHGetValueW, and reading
// HKCR\Folder\shell\open\command through one failed, so every folder open ran an empty
// command line
const advapiKeyResolvers = new WeakMap<NtKernel, (hkey: number) => string | null>();

export function setAdvapiKeyResolver(kernel: NtKernel, resolve: (hkey: number) => string | null): void {
	advapiKeyResolvers.set(kernel, resolve);
}

function hkeyToRootPath(hkey: number, kernel: NtKernel): string | null {
	const u = hkey >>> 0;
	if (u === HKEY_CLASSES_ROOT) return 'HKCR';
	if (u === HKEY_CURRENT_USER) return 'HKCU';
	if (u === HKEY_LOCAL_MACHINE) return 'HKLM';
	if (u === HKEY_USERS) return 'HKU';
	const entry = kernel.objectManager.handles.get<NtKeyObjectLike>(hkey, 'Key');
	if (entry) return entry.object.keyPath;
	return advapiKeyResolvers.get(kernel)?.(u) ?? null;
}

function encodeRegValueBytes(value: RegValue, isWide: boolean): Uint8Array {
	switch (value.type) {
		case RegValueType.REG_SZ:
		case RegValueType.REG_EXPAND_SZ:
			return isWide ? encodeUtf16Le(value.data, true) : encodeAscii(value.data, true);
		case RegValueType.REG_DWORD: {
			const out = new Uint8Array(4);
			new DataView(out.buffer).setUint32(0, value.data >>> 0, true);
			return out;
		}
		case RegValueType.REG_QWORD: {
			const out = new Uint8Array(8);
			new DataView(out.buffer).setBigUint64(0, BigInt.asUintN(64, value.data), true);
			return out;
		}
		case RegValueType.REG_MULTI_SZ: {
			const joined = value.data.join('\0') + '\0';
			return isWide ? encodeUtf16Le(joined, true) : encodeAscii(joined, true);
		}
		case RegValueType.REG_BINARY:
		case RegValueType.REG_NONE:
		default:
			return value.data;
	}
}

function decodeRegValueBytes(type: number, bytes: Uint8Array, isWide: boolean): RegValue {
	switch (type) {
		case RegValueType.REG_SZ:
		case RegValueType.REG_EXPAND_SZ: {
			let text = '';
			if (isWide) {
				const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
				for (let i = 0; i + 1 < bytes.length; i += 2) {
					const ch = dv.getUint16(i, true);
					if (ch === 0) break;
					text += String.fromCharCode(ch);
				}
			} else {
				for (let i = 0; i < bytes.length; i++) {
					if (bytes[i] === 0) break;
					text += String.fromCharCode(bytes[i]);
				}
			}
			return { type: type as typeof RegValueType.REG_SZ | typeof RegValueType.REG_EXPAND_SZ, data: text };
		}
		case RegValueType.REG_DWORD: {
			const val = bytes.length >= 4 ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true) : 0;
			return { type: RegValueType.REG_DWORD, data: val };
		}
		case RegValueType.REG_QWORD: {
			const val = bytes.length >= 8 ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(0, true) : 0n;
			return { type: RegValueType.REG_QWORD, data: val };
		}
		case RegValueType.REG_MULTI_SZ: {
			const raw = decodeRegValueBytes(RegValueType.REG_SZ, bytes, isWide);
			const str = typeof raw.data === 'string' ? raw.data : '';
			return { type: RegValueType.REG_MULTI_SZ, data: str ? str.split('\0').filter(Boolean) : [] };
		}
		case RegValueType.REG_NONE:
			return { type: RegValueType.REG_NONE, data: bytes.slice() };
		case RegValueType.REG_BINARY:
		default:
			return { type: RegValueType.REG_BINARY, data: bytes.slice() };
	}
}

function mapNtStatusToDosError(status: number): number {
	const s = status >>> 0;
	switch (s) {
		case 0x0000_0000: return 0; // STATUS_SUCCESS
		case 0x8000_0005: return 234; // STATUS_BUFFER_OVERFLOW -> ERROR_MORE_DATA
		case 0x8000_0006: return 18; // STATUS_NO_MORE_FILES -> ERROR_NO_MORE_FILES
		case 0x8000_001a: return 259; // STATUS_NO_MORE_ENTRIES -> ERROR_NO_MORE_ITEMS
		case 0xc000_0002: return 1; // STATUS_NOT_IMPLEMENTED -> ERROR_INVALID_FUNCTION
		case 0xc000_0008: return 6; // STATUS_INVALID_HANDLE -> ERROR_INVALID_HANDLE
		case 0xc000_000d: return 87; // STATUS_INVALID_PARAMETER -> ERROR_INVALID_PARAMETER
		case 0xc000_000f: return 2; // STATUS_NO_SUCH_FILE -> ERROR_FILE_NOT_FOUND
		case 0xc000_0011: return 38; // STATUS_END_OF_FILE -> ERROR_HANDLE_EOF
		case 0xc000_0017: return 14; // STATUS_NO_MEMORY -> ERROR_OUTOFMEMORY
		case 0xc000_0022: return 5; // STATUS_ACCESS_DENIED -> ERROR_ACCESS_DENIED
		case 0xc000_0023: return 122; // STATUS_BUFFER_TOO_SMALL -> ERROR_INSUFFICIENT_BUFFER
		case 0xc000_0033: return 123; // STATUS_OBJECT_NAME_INVALID -> ERROR_INVALID_NAME
		case 0xc000_0034: return 2; // STATUS_OBJECT_NAME_NOT_FOUND -> ERROR_FILE_NOT_FOUND
		case 0xc000_0035: return 183; // STATUS_OBJECT_NAME_COLLISION -> ERROR_ALREADY_EXISTS
		case 0xc000_003a: return 3; // STATUS_OBJECT_PATH_NOT_FOUND -> ERROR_PATH_NOT_FOUND
		case 0xc000_0043: return 32; // STATUS_SHARING_VIOLATION -> ERROR_SHARING_VIOLATION
		case 0xc000_007b: return 193; // STATUS_INVALID_IMAGE_FORMAT -> ERROR_BAD_EXE_FORMAT
		case 0xc000_00ba: return 5; // STATUS_FILE_IS_A_DIRECTORY -> ERROR_ACCESS_DENIED
		case 0xc000_0101: return 145; // STATUS_DIRECTORY_NOT_EMPTY -> ERROR_DIR_NOT_EMPTY
		case 0xc000_0103: return 267; // STATUS_NOT_A_DIRECTORY -> ERROR_DIRECTORY
		default: return 317; // ERROR_MR_MID_NOT_FOUND
	}
}

function combineWinPath(dir: string, file: string): string {
	const f = file.replace(/\//g, '\\');
	const d = dir.replace(/\//g, '\\');
	let combined: string;
	if (!d || /^[a-zA-Z]:/.test(f) || f.startsWith('\\\\')) {
		combined = f;
	} else if (f.startsWith('\\')) {
		const drive = /^[a-zA-Z]:/.exec(d);
		combined = drive ? `${drive[0]}${f}` : f;
	} else {
		const sep = d.endsWith('\\') ? '' : '\\';
		combined = f ? `${d}${sep}${f}` : d;
	}

	const drivePrefix = /^[a-zA-Z]:/.exec(combined)?.[0] ?? '';
	const isUnc = !drivePrefix && combined.startsWith('\\\\');
	const rest = drivePrefix ? combined.slice(2) : isUnc ? combined.slice(2) : combined;
	const leadingSlash = !isUnc && rest.startsWith('\\');
	const parts = rest.split('\\');
	const stack: string[] = [];
	for (const part of parts) {
		if (!part || part === '.') continue;
		if (part === '..') {
			if (stack.length > 0 && stack[stack.length - 1] !== '..') {
				stack.pop();
			} else if (!drivePrefix && !leadingSlash && !isUnc) {
				stack.push('..');
			}
		} else {
			stack.push(part);
		}
	}
	if (isUnc) return `\\\\${stack.join('\\')}`;
	if (drivePrefix) return `${drivePrefix}\\${stack.join('\\')}`;
	return (leadingSlash ? '\\' : '') + stack.join('\\');
}

function getHashDigestLength(algId: string): number {
	const u = algId.toUpperCase();
	if (u === 'MD5') return 16;
	if (u === 'SHA1' || u === 'SHA-1') return 20;
	if (u === 'SHA384' || u === 'SHA-384') return 48;
	if (u === 'SHA512' || u === 'SHA-512') return 64;
	return 32; // SHA256 default
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
	let total = 0;
	for (const c of chunks) total += c.length;
	const out = new Uint8Array(total);
	let off = 0;
	for (const c of chunks) {
		out.set(c, off);
		off += c.length;
	}
	return out;
}

// Pure-TS MD5 fallback for BCryptFinishHash when MD5 is requested (WebCrypto omits MD5).
function computeMd5(input: Uint8Array): Uint8Array {
	const s = [
		7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
		5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
		4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
		6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
	];
	const K = new Uint32Array(64);
	for (let i = 0; i < 64; i++) {
		K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x1_0000_0000) >>> 0;
	}
	const origLen = input.length;
	const padLen = ((56 - ((origLen + 1) % 64)) + 64) % 64;
	const msg = new Uint8Array(origLen + 1 + padLen + 8);
	msg.set(input, 0);
	msg[origLen] = 0x80;
	const dv = new DataView(msg.buffer);
	const bitLen = BigInt(origLen) * 8n;
	dv.setBigUint64(msg.length - 8, bitLen, true);

	let a0 = 0x67452301;
	let b0 = 0xefcdab89;
	let c0 = 0x98badcfe;
	let d0 = 0x10325476;
	const M = new Uint32Array(16);

	for (let off = 0; off < msg.length; off += 64) {
		for (let j = 0; j < 16; j++) M[j] = dv.getUint32(off + j * 4, true);
		let A = a0;
		let B = b0;
		let C = c0;
		let D = d0;
		for (let i = 0; i < 64; i++) {
			let F: number;
			let g: number;
			if (i < 16) {
				F = (B & C) | (~B & D);
				g = i;
			} else if (i < 32) {
				F = (D & B) | (~D & C);
				g = (5 * i + 1) % 16;
			} else if (i < 48) {
				F = B ^ C ^ D;
				g = (3 * i + 5) % 16;
			} else {
				F = C ^ (B | ~D);
				g = (7 * i) % 16;
			}
			F = (F + A + K[i] + M[g]) >>> 0;
			A = D;
			D = C;
			C = B;
			const rot = s[i];
			B = (B + (((F << rot) | (F >>> (32 - rot))) >>> 0)) >>> 0;
		}
		a0 = (a0 + A) >>> 0;
		b0 = (b0 + B) >>> 0;
		c0 = (c0 + C) >>> 0;
		d0 = (d0 + D) >>> 0;
	}
	const out = new Uint8Array(16);
	const outDv = new DataView(out.buffer);
	outDv.setUint32(0, a0, true);
	outDv.setUint32(4, b0, true);
	outDv.setUint32(8, c0, true);
	outDv.setUint32(12, d0, true);
	return out;
}

async function computeDigest(algId: string, data: Uint8Array): Promise<Uint8Array> {
	const u = algId.toUpperCase();
	if (u === 'MD5') return computeMd5(data);
	const webName =
		u === 'SHA1' || u === 'SHA-1'
			? 'SHA-1'
			: u === 'SHA384' || u === 'SHA-384'
				? 'SHA-384'
				: u === 'SHA512' || u === 'SHA-512'
					? 'SHA-512'
					: 'SHA-256';
	const g = globalThis as unknown as {
		crypto?: { subtle?: { digest: (alg: string, buf: BufferSource) => Promise<ArrayBuffer> } };
	};
	if (g.crypto?.subtle) {
		const copy = new Uint8Array(data.byteLength);
		copy.set(data);
		const res = await g.crypto.subtle.digest(webName, copy);
		return new Uint8Array(res);
	}
	return new Uint8Array(getHashDigestLength(algId));
}

function getSysColorValue(colorId: number): number {
	switch (colorId) {
		case 0: return 0x00c8c8c8; // COLOR_SCROLLBAR
		case 1: return 0x00804000; // COLOR_BACKGROUND
		case 2: return 0x00d1b499; // COLOR_ACTIVECAPTION
		case 3: return 0x00dbcdbf; // COLOR_INACTIVECAPTION
		case 4: return 0x00f0f0f0; // COLOR_MENU
		case 5: return 0x00ffffff; // COLOR_WINDOW
		case 6: return 0x00646464; // COLOR_WINDOWFRAME
		case 7: return 0x00000000; // COLOR_MENUTEXT
		case 8: return 0x00000000; // COLOR_WINDOWTEXT
		case 9: return 0x00000000; // COLOR_CAPTIONTEXT
		case 13: return 0x00d77800; // COLOR_HIGHLIGHT
		case 14: return 0x00ffffff; // COLOR_HIGHLIGHTTEXT
		case 15: return 0x00f0f0f0; // COLOR_BTNFACE
		case 16: return 0x00a0a0a0; // COLOR_BTNSHADOW
		case 17: return 0x006d6d6d; // COLOR_GRAYTEXT
		case 18: return 0x00000000; // COLOR_BTNTEXT
		case 20: return 0x00ffffff; // COLOR_BTNHIGHLIGHT
		case 24: return 0x00e1ffff; // COLOR_INFOBK
		default: return 0x00f0f0f0;
	}
}

function getSafeArrayElemSize(vt: number): number {
	switch (vt & 0x0fff) {
		case 16: // VT_I1
		case 17: // VT_UI1
			return 1;
		case 2: // VT_I2
		case 11: // VT_BOOL
		case 18: // VT_UI2
			return 2;
		case 3: // VT_I4
		case 4: // VT_R4
		case 8: // VT_BSTR
		case 9: // VT_DISPATCH
		case 10: // VT_ERROR
		case 13: // VT_UNKNOWN
		case 19: // VT_UI4
		case 22: // VT_INT
		case 23: // VT_UINT
			return 4;
		case 5: // VT_R8
		case 6: // VT_CY
		case 7: // VT_DATE
		case 20: // VT_I8
		case 21: // VT_UI8
			return 8;
		case 12: // VT_VARIANT
			return 16;
		default:
			return 4;
	}
}

export class LiberNtDllPack {
	private nextSynthHandle = 0x7000_0100;
	private readonly tokenHandles = new Set<number>();
	private readonly threadHandles = new Set<number>();
	private readonly themeHandles = new Map<number, string>();
	// the theme OpenThemeData last opened for each window, for GetWindowTheme
	readonly windowThemes = new Map<number, number>();

	// the class list an HTHEME was opened for, undefined for a handle that is not one
	themeClassList(hTheme: number): string | undefined {
		return this.themeHandles.get(hTheme >>> 0);
	}
	private readonly immContexts = new Map<number, ImmContextState>();
	private readonly hwndImmMap = new Map<number, number>();
	private readonly bcryptAlgs = new Map<number, BCryptAlgEntry>();
	private readonly bcryptHashes = new Map<number, BCryptHashEntry>();
	private readonly cryptProvs = new Set<number>();
	private readonly devInfoSets = new Set<number>();
	private readonly bootTimeMs = Date.now();
	private comInitCount = 0;
	private readonly imports: HleImportRegistry | null;
	private systemProvider: LiberNtSystemProvider | null;
	private readonly comVtables = new Map<string, number>();
	private readonly dxDiagContainers = new Map<number, DxDiagNode>();
	private dxDiagRoot: DxDiagNode | null = null;
	private drawThemeBackgroundCallback:
		| ((
				classList: string,
				hdc: number,
				partId: number,
				stateId: number,
				rect: { left: number; top: number; right: number; bottom: number },
				clipRect: { left: number; top: number; right: number; bottom: number } | null,
		  ) => void)
		| null = null;
	private themeCompatProfile = 'winxp';
	private getSysColorCallback: ((index: number) => number) | null = null;
	readonly win3d: Win3dEngine;

	setThemeProfile(profile: string, getSysColor?: (index: number) => number): void {
		this.themeCompatProfile = (profile || 'winxp').toLowerCase();
		if (getSysColor) this.getSysColorCallback = getSysColor;
	}

	private isClassicUnthemedEra(): boolean {
		const p = this.themeCompatProfile;
		return p === 'win31' || p === 'win95' || p === 'win98' || p === 'winme' || p === 'winnt4' || p === 'win2k';
	}

	private resolveThemeSysColor(colorId: number): number {
		if (this.getSysColorCallback) return this.getSysColorCallback(colorId);
		return getSysColorValue(colorId);
	}

	constructor(
		imports?: HleImportRegistry,
		systemProvider?: LiberNtSystemProvider,
		win3dOptions?: Win3dEngineOptions,
	) {
		this.imports = imports ?? null;
		this.systemProvider = systemProvider ?? null;
		this.win3d = new Win3dEngine(this.imports, win3dOptions);
	}

	private invokeStdcallCb: ((fnAddr: number, args: number[]) => Promise<number>) | null = null;
	private readonly bandSiteBands = new Map<number, number[]>();
	private readonly bandSiteRebars = new Map<number, number>();
	private readonly registeredClassFactories = new Map<string, { factory: number; cookie: number }>();
	private nextComClassCookie = 1;
	private readonly oleStorages = new Map<
		number,
		{ name: string; clsid: Uint8Array; streams: Map<string, number>; storages: Map<string, number> }
	>();
	private readonly oleStreams = new Map<number, { name: string; data: Uint8Array; pos: number }>();
	private readonly oleMonikers = new Map<number, { clsid: Uint8Array }>();

	setInvokeStdcallCallback(cb: ((fnAddr: number, args: number[]) => Promise<number>) | null): void {
		this.invokeStdcallCb = cb;
	}

	// registry-driven InprocServer32 activation (src/nt/com/inprocServer.ts) for CLSIDs no HLE
	// class covers; win32Hle.ts wires it to its LoadLibrary and registry
	private inprocActivator: InprocServerActivator | null = null;

	setInprocServerActivator(activator: InprocServerActivator | null): void {
		this.inprocActivator = activator;
	}

	setDrawThemeBackgroundCallback(
		cb:
			| ((
					classList: string,
					hdc: number,
					partId: number,
					stateId: number,
					rect: { left: number; top: number; right: number; bottom: number },
					clipRect: { left: number; top: number; right: number; bottom: number } | null,
			  ) => void)
			| null,
	): void {
		this.drawThemeBackgroundCallback = cb;
	}

	setSystemProvider(provider: LiberNtSystemProvider | null): void {
		this.systemProvider = provider;
	}

	getSystemProvider(): LiberNtSystemProvider | null {
		return this.systemProvider;
	}

	private listLiveProcesses(kernel: NtKernel): LiveWin32ProcessInfo[] {
		if (this.systemProvider) {
			const live = this.systemProvider.listProcesses();
			if (live.length > 0) return live;
		}
		return kernel.listProcesses().map((p) => ({
			pid: p.pid,
			parentPid: p.parentPid,
			sessionId: p.sessionId,
			imageName: p.imageName,
			windowTitle: p.imageName,
			workingSetBytes: 4 * 1024 * 1024,
			cpuMs: 100,
			startedAt: this.bootTimeMs,
			handleCount: 32,
			threadCount: 1,
			basePriority: 8,
		}));
	}

	private writeMibIfRow(mem: GuestMemory, pIfRow: number, ifIndex: number): void {
		const stats = this.systemProvider?.getNetworkStats?.() ?? {
			inOctets: 0,
			outOctets: 0,
			inUcastPkts: 0,
			outUcastPkts: 0,
			speedBps: 100_000_000,
		};
		const ifaceName = '\\DEVICE\\TCPIP_{LIBERNT-VIRTUAL-ETH0}';
		const descr = 'vibeOS Virtual Ethernet Adapter';
		mem.zero(pIfRow, 860);
		mem.writeWString(pIfRow + 0, ifaceName, 256);
		mem.writeU32(pIfRow + 512, ifIndex >>> 0); // dwIndex
		mem.writeU32(pIfRow + 516, 6); // MIB_IF_TYPE_ETHERNET
		mem.writeU32(pIfRow + 520, 1500); // dwMtu
		mem.writeU32(pIfRow + 524, (stats.speedBps ?? 100_000_000) >>> 0); // dwSpeed
		mem.writeU32(pIfRow + 528, 6); // dwPhysAddrLen
		mem.writeBytes(pIfRow + 532, new Uint8Array([0x02, 0x00, 0x56, 0x49, 0x42, 0x45]));
		mem.writeU32(pIfRow + 540, 1); // dwAdminStatus (UP)
		mem.writeU32(pIfRow + 544, 5); // IF_OPER_STATUS_OPERATIONAL
		mem.writeU32(pIfRow + 548, 0); // dwLastChange
		mem.writeU32(pIfRow + 552, stats.inOctets >>> 0); // dwInOctets
		mem.writeU32(pIfRow + 556, stats.inUcastPkts >>> 0); // dwInUcastPkts
		mem.writeU32(pIfRow + 576, stats.outOctets >>> 0); // dwOutOctets
		mem.writeU32(pIfRow + 580, stats.outUcastPkts >>> 0); // dwOutUcastPkts
		mem.writeU32(pIfRow + 600, descr.length + 1); // dwDescrLen
		mem.writeCString(pIfRow + 604, descr, 256); // bDescr
	}

	// IOleWindow::GetWindow of a guest COM object (CBandSite reads its parent
	// window from the desk bar site this way)
	private async oleWindowOf(mem: GuestMemory, punk: number): Promise<number> {
		if (!this.invokeStdcallCb) return 0;
		const vt = mem.readU32(punk) >>> 0;
		const qi = vt !== 0 ? (mem.readU32(vt) >>> 0) : 0;
		if (qi === 0) return 0;
		const scratch = mem.heapAlloc(24, true);
		try {
			// IID_IOleWindow = {00000114-0000-0000-C000-000000000046}
			mem.writeU32(scratch, 0x0000_0114);
			mem.writeU32(scratch + 4, 0);
			mem.writeU32(scratch + 8, 0x0000_00c0);
			mem.writeU32(scratch + 12, 0x4600_0000);
			const hr = await this.invokeStdcallCb(qi, [punk, scratch, scratch + 16]);
			const pow = hr === 0 ? (mem.readU32(scratch + 16) >>> 0) : 0;
			if (pow === 0) return 0;
			const owVt = mem.readU32(pow) >>> 0;
			const getWindow = owVt !== 0 ? (mem.readU32(owVt + 12) >>> 0) : 0;
			const release = owVt !== 0 ? (mem.readU32(owVt + 8) >>> 0) : 0;
			mem.writeU32(scratch + 20, 0);
			if (getWindow !== 0) await this.invokeStdcallCb(getWindow, [pow, scratch + 20]);
			if (release !== 0) await this.invokeStdcallCb(release, [pow]);
			return mem.readU32(scratch + 20) >>> 0;
		} finally {
			mem.heapFree(scratch);
		}
	}

	// creates a window through the guest's own user32!CreateWindowExW thunk, so
	// it lands in the window manager like any window the program made
	private async createGuestChildWindow(mem: GuestMemory, className: string, parent: number, style: number): Promise<number> {
		if (!this.invokeStdcallCb || !this.imports) return 0;
		const thunk = this.imports.register('user32.dll', 'CreateWindowExW').thunkAddr;
		const name = mem.heapAlloc((className.length + 1) * 2, true);
		for (let i = 0; i < className.length; i++) mem.writeU16(name + i * 2, className.charCodeAt(i));
		try {
			return (await this.invokeStdcallCb(thunk, [0, name, 0, style >>> 0, 0, 0, 0, 0, parent, 0, 0, 0])) >>> 0;
		} finally {
			mem.heapFree(name);
		}
	}

	private getOrCreateComVtable(mem: GuestMemory, ifaceName: string, methods: readonly string[]): number {
		const cached = this.comVtables.get(ifaceName);
		if (cached !== undefined) return cached;
		if (!this.imports) return 0;
		const vtableAddr = mem.heapAlloc(methods.length * 4, true);
		for (let i = 0; i < methods.length; i++) {
			const entry = this.imports.register('ole32.dll', `${ifaceName}::${methods[i]}`);
			mem.writeU32(vtableAddr + i * 4, entry.thunkAddr);
		}
		this.comVtables.set(ifaceName, vtableAddr);
		return vtableAddr;
	}

	private allocDxDiagContainer(mem: GuestMemory, node: DxDiagNode): number {
		const vtable = this.getOrCreateComVtable(mem, 'IDxDiagContainer', [
			'QueryInterface',
			'AddRef',
			'Release',
			'GetNumberOfChildContainers',
			'EnumChildContainerNames',
			'GetChildContainer',
			'GetNumberOfProps',
			'EnumPropNames',
			'GetProp',
		]);
		const obj = mem.heapAlloc(16, true);
		mem.writeU32(obj, vtable);
		mem.writeU32(obj + 4, 1); // refCount
		this.dxDiagContainers.set(obj, node);
		return obj;
	}

	private allocOleStorage(mem: GuestMemory, name: string): number {
		const vtable = this.getOrCreateComVtable(mem, 'IStorage', [
			'QueryInterface',
			'AddRef',
			'Release',
			'CreateStream',
			'OpenStream',
			'CreateStorage',
			'OpenStorage',
			'CopyTo',
			'MoveElementTo',
			'Commit',
			'Revert',
			'EnumElements',
			'DestroyElement',
			'RenameElement',
			'SetElementTimes',
			'SetClass',
			'SetStateBits',
			'Stat',
		]);
		if (vtable === 0) return 0;
		const obj = mem.heapAlloc(16, true);
		if (obj === 0) return 0;
		mem.writeU32(obj, vtable);
		mem.writeU32(obj + 4, 1);
		this.oleStorages.set(obj, {
			name,
			clsid: new Uint8Array(16),
			streams: new Map(),
			storages: new Map(),
		});
		return obj;
	}

	private allocOleStream(mem: GuestMemory, name: string): number {
		const vtable = this.getOrCreateComVtable(mem, 'IStream', [
			'QueryInterface',
			'AddRef',
			'Release',
			'Read',
			'Write',
			'Seek',
			'SetSize',
			'CopyTo',
			'Commit',
			'Revert',
			'LockRegion',
			'UnlockRegion',
			'Stat',
			'Clone',
		]);
		if (vtable === 0) return 0;
		const obj = mem.heapAlloc(16, true);
		if (obj === 0) return 0;
		mem.writeU32(obj, vtable);
		mem.writeU32(obj + 4, 1);
		this.oleStreams.set(obj, { name, data: new Uint8Array(0), pos: 0 });
		return obj;
	}

	private allocClassMoniker(mem: GuestMemory, clsid: Uint8Array): number {
		const vtable = this.getOrCreateComVtable(mem, 'IMoniker', [
			'QueryInterface',
			'AddRef',
			'Release',
			'GetClassID',
			'IsDirty',
			'Load',
			'Save',
			'GetSizeMax',
			'BindToObject',
			'BindToStorage',
			'Reduce',
			'ComposeWith',
			'Enum',
			'IsEqual',
			'Hash',
			'IsRunning',
			'GetTimeOfLastChange',
			'Inverse',
			'CommonPrefixWith',
			'RelativePathTo',
			'GetDisplayName',
			'ParseDisplayName',
			'IsSystemMoniker',
		]);
		if (vtable === 0) return 0;
		const obj = mem.heapAlloc(16, true);
		if (obj === 0) return 0;
		mem.writeU32(obj, vtable);
		mem.writeU32(obj + 4, 1);
		this.oleMonikers.set(obj, { clsid });
		return obj;
	}

	private allocBstrFromString(mem: GuestMemory, text: string): number {
		const byteLen = text.length * 2;
		const base = mem.heapAlloc(4 + byteLen + 2, true);
		if (base === 0) return 0;
		mem.writeU32(base, byteLen);
		for (let i = 0; i < text.length; i++) {
			mem.writeU16(base + 4 + i * 2, text.charCodeAt(i));
		}
		mem.writeU16(base + 4 + byteLen, 0);
		return (base + 4) >>> 0;
	}

	private allocHandle(): number {
		const h = this.nextSynthHandle >>> 0;
		this.nextSynthHandle = (this.nextSynthHandle + 4) >>> 0;
		return h;
	}

	async dispatch(
		dll: string,
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		kernel: NtKernel,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
		returnCdecl: ReturnCdeclFn,
	): Promise<boolean> {
		const d = normalizeDllName(dll);
		switch (d) {
			case 'ntdll':
				return this.dispatchNtdll(fn, cpu, mem, kernel, readArg, returnStdcall, returnCdecl);
			case 'dcomp':
				return this.dispatchDcomp(fn, cpu, mem, readArg, returnStdcall);
			case 'ole32':
				return await this.dispatchOle32(fn, cpu, mem, kernel, readArg, returnStdcall);
			case 'oleaut32':
			case 'olepro32':
				return this.dispatchOleaut32(fn, cpu, mem, readArg, returnStdcall);
			case 'shlwapi':
				return this.dispatchShlwapi(fn, cpu, mem, kernel, readArg, returnStdcall);
			case 'version':
				return this.dispatchVersion(fn, cpu, mem, kernel, readArg, returnStdcall);
			case 'uxtheme':
				return this.dispatchUxtheme(fn, cpu, mem, kernel, readArg, returnStdcall);
			case 'imm32':
				return this.dispatchImm32(fn, cpu, mem, readArg, returnStdcall);
			case 'bcrypt':
				return this.dispatchBcrypt(fn, cpu, mem, readArg, returnStdcall);
			case 'crypt32':
				return this.dispatchCrypt32(fn, cpu, mem, readArg, returnStdcall);
			case 'psapi':
				return this.dispatchPsapi(fn, cpu, mem, kernel, readArg, returnStdcall);
			case 'dbghelp':
				return this.dispatchDbghelp(fn, cpu, mem, readArg, returnStdcall);
			case 'iphlpapi':
				return this.dispatchIphlpapi(fn, cpu, mem, readArg, returnStdcall);
			case 'powrprof':
				return this.dispatchPowrprof(fn, cpu, mem, kernel, readArg, returnStdcall);
			case 'setupapi':
				return this.dispatchSetupapi(fn, cpu, mem, readArg, returnStdcall);
			case 'wtsapi32':
				return this.dispatchWtsapi32(fn, cpu, mem, readArg, returnStdcall);
			case 'dxgi':
			case 'libegl':
			case 'libglesv2':
			case 'd2d1':
			case 'dwrite':
			case 'dwmapi':
			case 'shcore':
			case 'vulkan-1':
				return this.win3d.dispatch(dll, fn, cpu, mem, readArg, returnStdcall, returnCdecl);
			default:
				return false;
		}
	}

	// =========================================================================
	// 1. ntdll.dll (NT Native Executive, RTL helpers, 64-bit math & CRT)
	// =========================================================================
	private async dispatchNtdll(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		kernel: NtKernel,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
		returnCdecl: ReturnCdeclFn,
	): Promise<boolean> {
		const normFn = fn.startsWith('Zw') ? 'Nt' + fn.slice(2) : fn;

		switch (normFn) {
			case 'wcstol':
			case 'wcstoul': {
				const strPtr = readArg(cpu, 0);
				const endPtrOut = readArg(cpu, 1);
				let base = readArg(cpu, 2) | 0;
				const unsigned = normFn === 'wcstoul';
				if (strPtr === 0) {
					if (endPtrOut !== 0) mem.writeU32(endPtrOut, 0);
					returnCdecl(cpu, 0);
					return true;
				}
				const text = mem.readWString(strPtr, 512);
				let i = 0;
				while (i < text.length && /\s/.test(text[i])) i++;
				let neg = false;
				if (text[i] === '+') i++;
				else if (text[i] === '-') {
					neg = true;
					i++;
				}
				if (base === 0) {
					if (text[i] === '0' && (text[i + 1] === 'x' || text[i + 1] === 'X')) {
						base = 16;
						i += 2;
					} else if (text[i] === '0') {
						base = 8;
					} else {
						base = 10;
					}
				} else if (base === 16 && text[i] === '0' && (text[i + 1] === 'x' || text[i + 1] === 'X')) {
					i += 2;
				}
				let acc = 0;
				let digits = 0;
				while (i < text.length) {
					const ch = text.charCodeAt(i);
					let d = -1;
					if (ch >= 48 && ch <= 57) d = ch - 48;
					else if (ch >= 65 && ch <= 90) d = ch - 55;
					else if (ch >= 97 && ch <= 122) d = ch - 87;
					if (d < 0 || d >= base) break;
					acc = acc * base + d;
					digits++;
					i++;
				}
				if (endPtrOut !== 0) {
					mem.writeU32(endPtrOut, digits > 0 ? (strPtr + i * 2) >>> 0 : strPtr >>> 0);
				}
				const result = neg ? (-acc) | 0 : unsigned ? acc >>> 0 : acc | 0;
				returnCdecl(cpu, result >>> 0);
				return true;
			}

			case 'NtCreateFile': {
				const pHandle = readArg(cpu, 0);
				const desiredAccess = readArg(cpu, 1);
				const pObjAttr = readArg(cpu, 2);
				const pIoStatus = readArg(cpu, 3);
				const createDisp = readArg(cpu, 7) as NtFileDispositionValue;
				const createOptions = readArg(cpu, 8);
				const isDir = (createOptions & 0x0000_0001) !== 0;

				let objName = '';
				if (pObjAttr !== 0) {
					const pUni = mem.readU32(pObjAttr + 8);
					objName = stripNtPathPrefix(readUnicodeStringStruct(mem, pUni));
				}
				const res = await kernel.NtCreateFile(objName, desiredAccess, createDisp, isDir);
				if (pHandle !== 0 && ntSuccess(res.status)) {
					mem.writeU32(pHandle, res.handle >>> 0);
				}
				if (pIoStatus !== 0) {
					mem.writeU32(pIoStatus, res.status >>> 0);
					mem.writeU32(pIoStatus + 4, ntSuccess(res.status) ? 1 : 0);
				}
				returnStdcall(cpu, res.status, 11);
				return true;
			}

			case 'NtOpenFile': {
				const pHandle = readArg(cpu, 0);
				const desiredAccess = readArg(cpu, 1);
				const pObjAttr = readArg(cpu, 2);
				const pIoStatus = readArg(cpu, 3);
				const openOptions = readArg(cpu, 5);
				const isDir = (openOptions & 0x0000_0001) !== 0;

				let objName = '';
				if (pObjAttr !== 0) {
					const pUni = mem.readU32(pObjAttr + 8);
					objName = stripNtPathPrefix(readUnicodeStringStruct(mem, pUni));
				}
				const res = await kernel.NtCreateFile(objName, desiredAccess, NtFileDisposition.FILE_OPEN, isDir);
				if (pHandle !== 0 && ntSuccess(res.status)) {
					mem.writeU32(pHandle, res.handle >>> 0);
				}
				if (pIoStatus !== 0) {
					mem.writeU32(pIoStatus, res.status >>> 0);
					mem.writeU32(pIoStatus + 4, ntSuccess(res.status) ? 1 : 0);
				}
				returnStdcall(cpu, res.status, 6);
				return true;
			}

			case 'NtReadFile': {
				const hFile = readArg(cpu, 0);
				const pIoStatus = readArg(cpu, 4);
				const pBuffer = readArg(cpu, 5);
				const length = readArg(cpu, 6);
				const pByteOffset = readArg(cpu, 7);
				let offset: number | undefined;
				if (pByteOffset !== 0) {
					const rawOff = mem.readI64(pByteOffset);
					if (rawOff >= 0n) offset = Number(rawOff);
				}
				const res = await kernel.NtReadFile(hFile, length, offset);
				if (ntSuccess(res.status) && pBuffer !== 0 && res.bytesRead > 0) {
					mem.writeBytes(pBuffer, res.data);
				}
				if (pIoStatus !== 0) {
					mem.writeU32(pIoStatus, res.status >>> 0);
					mem.writeU32(pIoStatus + 4, res.bytesRead >>> 0);
				}
				returnStdcall(cpu, res.status, 9);
				return true;
			}

			case 'NtWriteFile': {
				const hFile = readArg(cpu, 0);
				const pIoStatus = readArg(cpu, 4);
				const pBuffer = readArg(cpu, 5);
				const length = readArg(cpu, 6);
				const pByteOffset = readArg(cpu, 7);
				let offset: number | undefined;
				if (pByteOffset !== 0) {
					const rawOff = mem.readI64(pByteOffset);
					if (rawOff >= 0n) offset = Number(rawOff);
				}
				const data = pBuffer !== 0 && length > 0 ? mem.readBytes(pBuffer, length) : new Uint8Array(0);
				const res = await kernel.NtWriteFile(hFile, data, offset);
				if (pIoStatus !== 0) {
					mem.writeU32(pIoStatus, res.status >>> 0);
					mem.writeU32(pIoStatus + 4, res.bytesWritten >>> 0);
				}
				returnStdcall(cpu, res.status, 9);
				return true;
			}

			case 'NtClose': {
				const h = readArg(cpu, 0) >>> 0;
				if (this.tokenHandles.delete(h) || this.threadHandles.delete(h)) {
					returnStdcall(cpu, STATUS_SUCCESS, 1);
					return true;
				}
				const status = kernel.NtClose(h);
				returnStdcall(cpu, status, 1);
				return true;
			}

			case 'NtQueryInformationFile': {
				const hFile = readArg(cpu, 0);
				const pIoStatus = readArg(cpu, 1);
				const pInfo = readArg(cpu, 2);
				const length = readArg(cpu, 3);
				const infoClass = readArg(cpu, 4);

				const entry =
					kernel.objectManager.handles.get<NtFileObjectLike>(hFile, 'File') ??
					kernel.objectManager.handles.get<NtFileObjectLike>(hFile, 'Directory');
				if (!entry) {
					if (pIoStatus !== 0) {
						mem.writeU32(pIoStatus, STATUS_INVALID_HANDLE);
						mem.writeU32(pIoStatus + 4, 0);
					}
					returnStdcall(cpu, STATUS_INVALID_HANDLE, 5);
					return true;
				}
				let fileSize = 0;
				let mtimeMs = Date.now();
				try {
					const st = await kernel.fs.stat(entry.object.posixPath);
					fileSize = st.size;
					mtimeMs = st.mtimeMs;
				} catch {
					// Keep defaults if stat fails
				}
				const fileTime = BigInt(Math.floor(mtimeMs)) * 10000n + FILETIME_EPOCH_DIFF;
				const attrs = entry.object.isDirectory
					? FileAttributes.FILE_ATTRIBUTE_DIRECTORY
					: FileAttributes.FILE_ATTRIBUTE_ARCHIVE;

				let written = 0;
				let status: number = STATUS_SUCCESS;
				if (infoClass === 4) {
					// FileBasicInformation (40 bytes)
					if (length < 40) {
						status = STATUS_BUFFER_TOO_SMALL;
					} else {
						mem.writeU64(pInfo + 0, fileTime);
						mem.writeU64(pInfo + 8, fileTime);
						mem.writeU64(pInfo + 16, fileTime);
						mem.writeU64(pInfo + 24, fileTime);
						mem.writeU32(pInfo + 32, attrs);
						mem.writeU32(pInfo + 36, 0);
						written = 40;
					}
				} else if (infoClass === 5) {
					// FileStandardInformation (24 bytes)
					if (length < 24) {
						status = STATUS_BUFFER_TOO_SMALL;
					} else {
						mem.writeU64(pInfo + 0, BigInt(fileSize));
						mem.writeU64(pInfo + 8, BigInt(fileSize));
						mem.writeU32(pInfo + 16, 1);
						mem.writeU8(pInfo + 20, 0);
						mem.writeU8(pInfo + 21, entry.object.isDirectory ? 1 : 0);
						mem.writeU16(pInfo + 22, 0);
						written = 24;
					}
				} else if (infoClass === 14) {
					// FilePositionInformation (8 bytes)
					if (length < 8) {
						status = STATUS_BUFFER_TOO_SMALL;
					} else {
						mem.writeU64(pInfo, BigInt(entry.object.position));
						written = 8;
					}
				} else if (infoClass === 9) {
					// FileNameInformation
					const nameBytes = encodeUtf16Le(entry.object.winPath, false);
					const needed = 4 + nameBytes.length;
					if (length < 4) {
						status = STATUS_BUFFER_TOO_SMALL;
					} else {
						mem.writeU32(pInfo, nameBytes.length);
						const copyLen = Math.min(nameBytes.length, length - 4);
						if (copyLen > 0) mem.writeBytes(pInfo + 4, nameBytes.subarray(0, copyLen));
						written = 4 + copyLen;
						if (length < needed) status = STATUS_BUFFER_OVERFLOW;
					}
				} else {
					if (pInfo !== 0 && length > 0) mem.zero(pInfo, length);
					written = length;
				}

				if (pIoStatus !== 0) {
					mem.writeU32(pIoStatus, status >>> 0);
					mem.writeU32(pIoStatus + 4, written >>> 0);
				}
				returnStdcall(cpu, status, 5);
				return true;
			}

			case 'NtQuerySystemInformation': {
				const infoClass = readArg(cpu, 0);
				const pInfo = readArg(cpu, 1);
				const length = readArg(cpu, 2);
				const pRetLen = readArg(cpu, 3);
				const sysInfo = kernel.NtQuerySystemInformation().info;
				const cpuCount = Math.max(1, Math.min(32, sysInfo.processorCount));

				if (infoClass === 0) {
					// SystemBasicInformation (44 bytes)
					const needed = 44;
					if (pRetLen !== 0) mem.writeU32(pRetLen, needed);
					if (pInfo === 0 || length < needed) {
						returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 4);
						return true;
					}
					mem.zero(pInfo, needed);
					mem.writeU32(pInfo + 0, 0); // Reserved
					mem.writeU32(pInfo + 4, 156250); // TimerResolution (15.625ms)
					mem.writeU32(pInfo + 8, 4096); // PageSize
					mem.writeU32(pInfo + 12, 65536); // NumberOfPhysicalPages (256 MiB)
					mem.writeU32(pInfo + 16, 1); // LowestPhysicalPageNumber
					mem.writeU32(pInfo + 20, 65536); // HighestPhysicalPageNumber
					mem.writeU32(pInfo + 24, 65536); // AllocationGranularity
					mem.writeU32(pInfo + 28, 0x0001_0000); // MinimumUserModeAddress
					mem.writeU32(pInfo + 32, 0x7ffe_ffff); // MaximumUserModeAddress
					mem.writeU32(pInfo + 36, ((1 << cpuCount) - 1) >>> 0); // ActiveProcessorsAffinityMask
					mem.writeU8(pInfo + 40, cpuCount & 0xff); // NumberOfProcessors
					returnStdcall(cpu, STATUS_SUCCESS, 4);
					return true;
				}

				if (infoClass === 1) {
					// SystemProcessorInformation (12 bytes)
					const needed = 12;
					if (pRetLen !== 0) mem.writeU32(pRetLen, needed);
					if (pInfo === 0 || length < needed) {
						returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 4);
						return true;
					}
					mem.writeU16(pInfo + 0, 0); // PROCESSOR_ARCHITECTURE_INTEL
					mem.writeU16(pInfo + 2, 6); // ProcessorLevel
					mem.writeU16(pInfo + 4, 0x0f00); // ProcessorRevision
					mem.writeU16(pInfo + 6, cpuCount); // MaximumProcessors
					mem.writeU32(pInfo + 8, 0); // ProcessorFeatureBits
					returnStdcall(cpu, STATUS_SUCCESS, 4);
					return true;
				}

				if (infoClass === 2) {
					// SystemPerformanceInformation (312 bytes on WinXP x86)
					const needed = 312;
					if (pRetLen !== 0) mem.writeU32(pRetLen, Math.min(length, needed));
					if (pInfo !== 0 && length >= 64) {
						mem.zero(pInfo, Math.min(length, needed));
						const procs = this.listLiveProcesses(kernel);
						let totalWsBytes = 0;
						for (const p of procs) totalWsBytes += p.workingSetBytes;
						const totalPages = 65536; // 256 MiB matching SystemBasicInformation
						const committedPages = Math.min(totalPages - 4096, Math.max(4096, Math.ceil(totalWsBytes / 4096)));
						const availablePages = Math.max(1024, totalPages - committedPages);
						const idleTicks = BigInt(Math.max(1, Date.now() - this.bootTimeMs)) * 8_000n;
						mem.writeU64(pInfo + 0, idleTicks); // IdleProcessTime
						mem.writeU32(pInfo + 44, availablePages >>> 0); // AvailablePages
						mem.writeU32(pInfo + 48, committedPages >>> 0); // CommittedPages
						mem.writeU32(pInfo + 52, totalPages >>> 0); // CommitLimit
						mem.writeU32(pInfo + 56, Math.min(totalPages, committedPages + 1024) >>> 0); // PeakCommitment
					}
					returnStdcall(cpu, STATUS_SUCCESS, 4);
					return true;
				}

				if (infoClass === 3) {
					// SystemTimeOfDayInformation (48 bytes)
					const needed = 48;
					if (pRetLen !== 0) mem.writeU32(pRetLen, needed);
					if (pInfo === 0 || length < needed) {
						returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 4);
						return true;
					}
					const bootFt = BigInt(this.bootTimeMs) * 10000n + FILETIME_EPOCH_DIFF;
					const nowFt = BigInt(Date.now()) * 10000n + FILETIME_EPOCH_DIFF;
					mem.zero(pInfo, needed);
					mem.writeU64(pInfo + 0, bootFt);
					mem.writeU64(pInfo + 8, nowFt);
					mem.writeU64(pInfo + 16, 0n);
					returnStdcall(cpu, STATUS_SUCCESS, 4);
					return true;
				}

				if (infoClass === 5) {
					// SystemProcessInformation
					const procs = this.listLiveProcesses(kernel);
					// 184-byte SYSTEM_PROCESS_INFORMATION + 64-byte SYSTEM_THREAD_INFORMATION
					const entryBaseSize = 184 + 64;
					let totalNeeded = 0;
					const encodedNames = procs.map((p) => encodeUtf16Le(p.imageName, true));
					const entrySizes = encodedNames.map((b) => (entryBaseSize + b.length + 7) & ~7);
					for (const sz of entrySizes) totalNeeded += sz;
					if (pRetLen !== 0) mem.writeU32(pRetLen, totalNeeded);
					if (pInfo === 0 || length < totalNeeded) {
						returnStdcall(cpu, STATUS_INFO_LENGTH_MISMATCH, 4);
						return true;
					}
					let cursor = pInfo;
					for (let i = 0; i < procs.length; i++) {
						const p = procs[i];
						const nameBuf = encodedNames[i];
						const entrySize = entrySizes[i];
						const wsBytes = Math.max(4096, p.workingSetBytes | 0) >>> 0;
						const cpuTicks = BigInt(Math.max(0, Math.floor(p.cpuMs))) * 10_000n;
						const kernelTicks = p.pid === 0 ? cpuTicks : cpuTicks / 3n;
						const userTicks = p.pid === 0 ? 0n : cpuTicks - kernelTicks;
						const createFt = BigInt(Math.max(0, Math.floor(p.startedAt))) * 10_000n + FILETIME_EPOCH_DIFF;

						mem.zero(cursor, entrySize);
						mem.writeU32(cursor + 0, i + 1 < procs.length ? entrySize : 0); // NextEntryOffset
						mem.writeU32(cursor + 4, 1); // NumberOfThreads (1 thread block follows at +184)
						mem.writeU64(cursor + 32, createFt); // CreateTime
						mem.writeU64(cursor + 40, userTicks); // UserTime
						mem.writeU64(cursor + 48, kernelTicks); // KernelTime
						const nameAddr = (cursor + entryBaseSize) >>> 0;
						mem.writeBytes(nameAddr, nameBuf);
						mem.writeU16(cursor + 56, nameBuf.length - 2); // ImageName.Length
						mem.writeU16(cursor + 58, nameBuf.length); // ImageName.MaximumLength
						mem.writeU32(cursor + 60, nameAddr); // ImageName.Buffer
						mem.writeU32(cursor + 64, (p.basePriority ?? 8) >>> 0); // BasePriority
						mem.writeU32(cursor + 68, p.pid >>> 0); // UniqueProcessId
						mem.writeU32(cursor + 72, p.parentPid >>> 0); // InheritedFromUniqueProcessId
						mem.writeU32(cursor + 76, (p.handleCount ?? 32) >>> 0); // HandleCount
						mem.writeU32(cursor + 80, p.sessionId >>> 0); // SessionId
						mem.writeU32(cursor + 88, (wsBytes * 2) >>> 0); // PeakVirtualSize
						mem.writeU32(cursor + 92, (wsBytes * 2) >>> 0); // VirtualSize
						mem.writeU32(cursor + 100, wsBytes); // PeakWorkingSetSize
						mem.writeU32(cursor + 104, wsBytes); // WorkingSetSize
						mem.writeU32(cursor + 124, wsBytes); // PagefileUsage
						mem.writeU32(cursor + 128, wsBytes); // PeakPagefileUsage
						mem.writeU32(cursor + 132, Math.ceil(wsBytes / 4096) >>> 0); // PrivatePageCount

						// SYSTEM_THREAD_INFORMATION at +184 (64 bytes)
						mem.writeU64(cursor + 184 + 0, kernelTicks); // KernelTime
						mem.writeU64(cursor + 184 + 8, userTicks); // UserTime
						mem.writeU64(cursor + 184 + 16, createFt); // CreateTime
						mem.writeU32(cursor + 184 + 32, p.pid >>> 0); // ClientId.UniqueProcess
						mem.writeU32(cursor + 184 + 36, (p.pid + 1) >>> 0); // ClientId.UniqueThread
						mem.writeU32(cursor + 184 + 40, (p.basePriority ?? 8) >>> 0); // Priority
						mem.writeU32(cursor + 184 + 44, (p.basePriority ?? 8) >>> 0); // BasePriority
						mem.writeU32(cursor + 184 + 52, 5); // ThreadState = Waiting

						cursor += entrySize;
					}
					returnStdcall(cpu, STATUS_SUCCESS, 4);
					return true;
				}

				if (infoClass === 8) {
					// SystemProcessorPerformanceInformation (48 bytes per CPU)
					const needed = 48 * cpuCount;
					if (pRetLen !== 0) mem.writeU32(pRetLen, needed);
					if (pInfo === 0 || length < needed) {
						returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 4);
						return true;
					}
					mem.zero(pInfo, needed);
					const ticks = BigInt(Math.max(1000, Date.now() - this.bootTimeMs + 1000)) * 10_000n;
					const activeProcs = Math.max(1, this.listLiveProcesses(kernel).length - 10);
					const busyPct = BigInt(Math.min(60, 6 + activeProcs * 4));
					const userTicks = (ticks * busyPct) / 100n;
					const idleTicks = ticks - userTicks;
					const kernelTicks = idleTicks + (userTicks / 4n); // KernelTime includes IdleTime on NT
					for (let i = 0; i < cpuCount; i++) {
						const off = pInfo + i * 48;
						mem.writeU64(off + 0, idleTicks);
						mem.writeU64(off + 8, kernelTicks);
						mem.writeU64(off + 16, userTicks);
					}
					returnStdcall(cpu, STATUS_SUCCESS, 4);
					return true;
				}

				// Fallback for other classes (e.g. SystemPerformanceInformation = 2)
				if (pInfo !== 0 && length > 0) mem.zero(pInfo, length);
				if (pRetLen !== 0) mem.writeU32(pRetLen, length);
				returnStdcall(cpu, STATUS_SUCCESS, 4);
				return true;
			}

			case 'NtQueryPerformanceCounter': {
				const pCounter = readArg(cpu, 0);
				const pFreq = readArg(cpu, 1);
				const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
				const ticks = BigInt(Math.floor(nowMs * 10000));
				if (pCounter !== 0) mem.writeU64(pCounter, ticks);
				if (pFreq !== 0) mem.writeU64(pFreq, 10_000_000n);
				returnStdcall(cpu, STATUS_SUCCESS, 2);
				return true;
			}

			case 'NtDelayExecution': {
				// Alertable, DelayInterval*: complete immediately in HLE
				returnStdcall(cpu, STATUS_SUCCESS, 2);
				return true;
			}

			case 'NtAllocateVirtualMemory': {
				const pBase = readArg(cpu, 1);
				const pSize = readArg(cpu, 3);
				const allocType = readArg(cpu, 4);
				const protect = readArg(cpu, 5);
				if (pBase === 0 || pSize === 0) {
					returnStdcall(cpu, STATUS_INVALID_PARAMETER, 6);
					return true;
				}
				const reqBase = mem.readU32(pBase);
				const reqSize = mem.readU32(pSize);
				const base = mem.virtualAlloc(reqBase, Math.max(1, reqSize), allocType, protect);
				if (base === 0) {
					returnStdcall(cpu, STATUS_NO_MEMORY, 6);
					return true;
				}
				mem.writeU32(pBase, base);
				mem.writeU32(pSize, (Math.max(1, reqSize) + 0xfff) & ~0xfff);
				returnStdcall(cpu, STATUS_SUCCESS, 6);
				return true;
			}

			case 'NtFreeVirtualMemory': {
				const pBase = readArg(cpu, 1);
				const pSize = readArg(cpu, 2);
				const freeType = readArg(cpu, 3);
				if (pBase === 0) {
					returnStdcall(cpu, STATUS_INVALID_PARAMETER, 4);
					return true;
				}
				const base = mem.readU32(pBase);
				const size = pSize !== 0 ? mem.readU32(pSize) : 0;
				mem.virtualFree(base, size, freeType);
				returnStdcall(cpu, STATUS_SUCCESS, 4);
				return true;
			}

			case 'NtProtectVirtualMemory': {
				const pOldProtect = readArg(cpu, 4);
				if (pOldProtect !== 0) mem.writeU32(pOldProtect, PAGE_READWRITE);
				returnStdcall(cpu, STATUS_SUCCESS, 5);
				return true;
			}

			case 'NtOpenKey': {
				const pHandle = readArg(cpu, 0);
				const pObjAttr = readArg(cpu, 2);
				if (pHandle === 0 || pObjAttr === 0) {
					returnStdcall(cpu, STATUS_INVALID_PARAMETER, 3);
					return true;
				}
				const rootDir = mem.readU32(pObjAttr + 4);
				const pUni = mem.readU32(pObjAttr + 8);
				const rootPath = rootDir !== 0 ? (hkeyToRootPath(rootDir, kernel) ?? undefined) : undefined;
				const keyPath = normalizeNtRegistryPath(readUnicodeStringStruct(mem, pUni), rootPath);
				const res = kernel.NtOpenKey(keyPath);
				if (ntSuccess(res.status)) mem.writeU32(pHandle, res.handle >>> 0);
				returnStdcall(cpu, res.status, 3);
				return true;
			}

			case 'NtCreateKey': {
				const pHandle = readArg(cpu, 0);
				const pObjAttr = readArg(cpu, 2);
				const pDisposition = readArg(cpu, 6);
				if (pHandle === 0 || pObjAttr === 0) {
					returnStdcall(cpu, STATUS_INVALID_PARAMETER, 7);
					return true;
				}
				const rootDir = mem.readU32(pObjAttr + 4);
				const pUni = mem.readU32(pObjAttr + 8);
				const rootPath = rootDir !== 0 ? (hkeyToRootPath(rootDir, kernel) ?? undefined) : undefined;
				const keyPath = normalizeNtRegistryPath(readUnicodeStringStruct(mem, pUni), rootPath);
				const res = kernel.NtCreateKey(keyPath);
				if (ntSuccess(res.status)) {
					mem.writeU32(pHandle, res.handle >>> 0);
					if (pDisposition !== 0) mem.writeU32(pDisposition, res.created ? 1 : 2);
				}
				returnStdcall(cpu, res.status, 7);
				return true;
			}

			case 'NtQueryValueKey': {
				const hKey = readArg(cpu, 0);
				const pValueName = readArg(cpu, 1);
				const infoClass = readArg(cpu, 2);
				const pInfo = readArg(cpu, 3);
				const length = readArg(cpu, 4);
				const pResultLen = readArg(cpu, 5);
				const valueName = readUnicodeStringStruct(mem, pValueName);
				const res = kernel.NtQueryValueKey(hKey, valueName);
				if (!ntSuccess(res.status) || !res.value) {
					returnStdcall(cpu, res.status, 6);
					return true;
				}
				const dataBytes = encodeRegValueBytes(res.value, true);
				const nameBytes = encodeUtf16Le(valueName, false);

				if (infoClass === 0) {
					// KeyValueBasicInformation: TitleIndex(4), Type(4), NameLength(4), Name[]
					const needed = 12 + nameBytes.length;
					if (pResultLen !== 0) mem.writeU32(pResultLen, needed);
					if (pInfo === 0 || length < needed) {
						returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 6);
						return true;
					}
					mem.writeU32(pInfo + 0, 0);
					mem.writeU32(pInfo + 4, res.value.type);
					mem.writeU32(pInfo + 8, nameBytes.length);
					mem.writeBytes(pInfo + 12, nameBytes);
					returnStdcall(cpu, STATUS_SUCCESS, 6);
					return true;
				}

				if (infoClass === 1) {
					// KeyValueFullInformation: TitleIndex(4), Type(4), DataOffset(4), DataLength(4), NameLength(4), Name[], Data[]
					const dataOffset = (20 + nameBytes.length + 3) & ~3;
					const needed = dataOffset + dataBytes.length;
					if (pResultLen !== 0) mem.writeU32(pResultLen, needed);
					if (pInfo === 0 || length < needed) {
						returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 6);
						return true;
					}
					mem.zero(pInfo, needed);
					mem.writeU32(pInfo + 0, 0);
					mem.writeU32(pInfo + 4, res.value.type);
					mem.writeU32(pInfo + 8, dataOffset);
					mem.writeU32(pInfo + 12, dataBytes.length);
					mem.writeU32(pInfo + 16, nameBytes.length);
					mem.writeBytes(pInfo + 20, nameBytes);
					mem.writeBytes(pInfo + dataOffset, dataBytes);
					returnStdcall(cpu, STATUS_SUCCESS, 6);
					return true;
				}

				// KeyValuePartialInformation (2): TitleIndex(4), Type(4), DataLength(4), Data[]
				const needed = 12 + dataBytes.length;
				if (pResultLen !== 0) mem.writeU32(pResultLen, needed);
				if (pInfo === 0 || length < needed) {
					returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 6);
					return true;
				}
				mem.writeU32(pInfo + 0, 0);
				mem.writeU32(pInfo + 4, res.value.type);
				mem.writeU32(pInfo + 8, dataBytes.length);
				mem.writeBytes(pInfo + 12, dataBytes);
				returnStdcall(cpu, STATUS_SUCCESS, 6);
				return true;
			}

			case 'NtSetValueKey': {
				const hKey = readArg(cpu, 0);
				const pValueName = readArg(cpu, 1);
				const type = readArg(cpu, 3);
				const pData = readArg(cpu, 4);
				const dataSize = readArg(cpu, 5);
				const valueName = readUnicodeStringStruct(mem, pValueName);
				const raw = pData !== 0 && dataSize > 0 ? mem.readBytes(pData, dataSize) : new Uint8Array(0);
				const regVal = decodeRegValueBytes(type, raw, true);
				const status = await kernel.NtSetValueKey(hKey, valueName, regVal);
				returnStdcall(cpu, status, 6);
				return true;
			}

			case 'NtEnumerateKey': {
				const hKey = readArg(cpu, 0);
				const index = readArg(cpu, 1);
				const infoClass = readArg(cpu, 2);
				const pInfo = readArg(cpu, 3);
				const length = readArg(cpu, 4);
				const pResultLen = readArg(cpu, 5);
				const keyPath = hkeyToRootPath(hKey, kernel);
				if (!keyPath) {
					returnStdcall(cpu, STATUS_INVALID_HANDLE, 6);
					return true;
				}
				const subKeys = kernel.registry.enumSubKeys(keyPath);
				if (!subKeys || index >= subKeys.length) {
					returnStdcall(cpu, STATUS_NO_MORE_ENTRIES, 6);
					return true;
				}
				const nameBytes = encodeUtf16Le(subKeys[index], false);
				if (infoClass === 3) {
					// KeyNameInformation: NameLength(4), Name[]
					const needed = 4 + nameBytes.length;
					if (pResultLen !== 0) mem.writeU32(pResultLen, needed);
					if (pInfo === 0 || length < needed) {
						returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 6);
						return true;
					}
					mem.writeU32(pInfo, nameBytes.length);
					mem.writeBytes(pInfo + 4, nameBytes);
					returnStdcall(cpu, STATUS_SUCCESS, 6);
					return true;
				}
				// KeyBasicInformation (0): LastWriteTime(8), TitleIndex(4), NameLength(4), Name[]
				const needed = 16 + nameBytes.length;
				if (pResultLen !== 0) mem.writeU32(pResultLen, needed);
				if (pInfo === 0 || length < needed) {
					returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 6);
					return true;
				}
				mem.writeU64(pInfo + 0, BigInt(Date.now()) * 10000n + FILETIME_EPOCH_DIFF);
				mem.writeU32(pInfo + 8, 0);
				mem.writeU32(pInfo + 12, nameBytes.length);
				mem.writeBytes(pInfo + 16, nameBytes);
				returnStdcall(cpu, STATUS_SUCCESS, 6);
				return true;
			}

			case 'NtEnumerateValueKey': {
				const hKey = readArg(cpu, 0);
				const index = readArg(cpu, 1);
				const infoClass = readArg(cpu, 2);
				const pInfo = readArg(cpu, 3);
				const length = readArg(cpu, 4);
				const pResultLen = readArg(cpu, 5);
				const keyPath = hkeyToRootPath(hKey, kernel);
				if (!keyPath) {
					returnStdcall(cpu, STATUS_INVALID_HANDLE, 6);
					return true;
				}
				const values = kernel.registry.enumValues(keyPath);
				if (!values || index >= values.length) {
					returnStdcall(cpu, STATUS_NO_MORE_ENTRIES, 6);
					return true;
				}
				const item = values[index];
				const nameBytes = encodeUtf16Le(item.name, false);
				const dataBytes = encodeRegValueBytes(item.value, true);
				if (infoClass === 0) {
					const needed = 12 + nameBytes.length;
					if (pResultLen !== 0) mem.writeU32(pResultLen, needed);
					if (pInfo === 0 || length < needed) {
						returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 6);
						return true;
					}
					mem.writeU32(pInfo + 0, 0);
					mem.writeU32(pInfo + 4, item.value.type);
					mem.writeU32(pInfo + 8, nameBytes.length);
					mem.writeBytes(pInfo + 12, nameBytes);
					returnStdcall(cpu, STATUS_SUCCESS, 6);
					return true;
				}
				if (infoClass === 1) {
					const dataOffset = (20 + nameBytes.length + 3) & ~3;
					const needed = dataOffset + dataBytes.length;
					if (pResultLen !== 0) mem.writeU32(pResultLen, needed);
					if (pInfo === 0 || length < needed) {
						returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 6);
						return true;
					}
					mem.zero(pInfo, needed);
					mem.writeU32(pInfo + 0, 0);
					mem.writeU32(pInfo + 4, item.value.type);
					mem.writeU32(pInfo + 8, dataOffset);
					mem.writeU32(pInfo + 12, dataBytes.length);
					mem.writeU32(pInfo + 16, nameBytes.length);
					mem.writeBytes(pInfo + 20, nameBytes);
					mem.writeBytes(pInfo + dataOffset, dataBytes);
					returnStdcall(cpu, STATUS_SUCCESS, 6);
					return true;
				}
				const needed = 12 + dataBytes.length;
				if (pResultLen !== 0) mem.writeU32(pResultLen, needed);
				if (pInfo === 0 || length < needed) {
					returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 6);
					return true;
				}
				mem.writeU32(pInfo + 0, 0);
				mem.writeU32(pInfo + 4, item.value.type);
				mem.writeU32(pInfo + 8, dataBytes.length);
				mem.writeBytes(pInfo + 12, dataBytes);
				returnStdcall(cpu, STATUS_SUCCESS, 6);
				return true;
			}

			case 'NtOpenProcessToken': {
				const pToken = readArg(cpu, 2);
				if (pToken === 0) {
					returnStdcall(cpu, STATUS_INVALID_PARAMETER, 3);
					return true;
				}
				const h = this.allocHandle();
				this.tokenHandles.add(h);
				mem.writeU32(pToken, h);
				returnStdcall(cpu, STATUS_SUCCESS, 3);
				return true;
			}

			case 'NtQueryInformationToken': {
				const infoClass = readArg(cpu, 1);
				const pInfo = readArg(cpu, 2);
				const length = readArg(cpu, 3);
				const pRetLen = readArg(cpu, 4);
				if (infoClass === 12 || infoClass === 18 || infoClass === 20) {
					// TokenSessionId (12), TokenElevationType (18), TokenElevation (20)
					if (pRetLen !== 0) mem.writeU32(pRetLen, 4);
					if (pInfo === 0 || length < 4) {
						returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 5);
						return true;
					}
					mem.writeU32(pInfo, infoClass === 18 ? 2 : 1);
					returnStdcall(cpu, STATUS_SUCCESS, 5);
					return true;
				}
				if (infoClass === 1) {
					// TokenUser: SID_AND_ATTRIBUTES (8 bytes) + SID (12 bytes: S-1-5-18)
					const needed = 20;
					if (pRetLen !== 0) mem.writeU32(pRetLen, needed);
					if (pInfo === 0 || length < needed) {
						returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 5);
						return true;
					}
					const sidPtr = pInfo + 8;
					mem.writeU32(pInfo + 0, sidPtr);
					mem.writeU32(pInfo + 4, 0);
					mem.writeU8(sidPtr + 0, 1); // Revision
					mem.writeU8(sidPtr + 1, 1); // SubAuthorityCount
					mem.zero(sidPtr + 2, 6);
					mem.writeU8(sidPtr + 7, 5); // SECURITY_NT_AUTHORITY
					mem.writeU32(sidPtr + 8, 18); // LocalSystem
					returnStdcall(cpu, STATUS_SUCCESS, 5);
					return true;
				}
				if (pRetLen !== 0) mem.writeU32(pRetLen, Math.min(length, 4));
				if (pInfo !== 0 && length > 0) mem.zero(pInfo, length);
				returnStdcall(cpu, STATUS_SUCCESS, 5);
				return true;
			}

			case 'NtOpenThread': {
				const pHandle = readArg(cpu, 0);
				if (pHandle === 0) {
					returnStdcall(cpu, STATUS_INVALID_PARAMETER, 4);
					return true;
				}
				const h = this.allocHandle();
				this.threadHandles.add(h);
				mem.writeU32(pHandle, h);
				returnStdcall(cpu, STATUS_SUCCESS, 4);
				return true;
			}

			case 'NtTerminateProcess': {
				const hProc = readArg(cpu, 0) >>> 0;
				const exitStatus = readArg(cpu, 1) | 0;
				if (hProc === 0 || hProc === 0xffff_ffff) {
					cpu.halted = true;
					returnStdcall(cpu, STATUS_SUCCESS, 2);
					return true;
				}
				const status = kernel.NtTerminateProcess(hProc, exitStatus);
				returnStdcall(cpu, status, 2);
				return true;
			}

			// --- RTL Helpers ---
			case 'RtlInitUnicodeString': {
				const pDest = readArg(cpu, 0);
				const pSrc = readArg(cpu, 1);
				if (pDest !== 0) {
					if (pSrc === 0) {
						mem.writeU16(pDest + 0, 0);
						mem.writeU16(pDest + 2, 0);
						mem.writeU32(pDest + 4, 0);
					} else {
						const str = mem.readWString(pSrc);
						const byteLen = Math.min(0xfffe, str.length * 2);
						mem.writeU16(pDest + 0, byteLen);
						mem.writeU16(pDest + 2, Math.min(0xffff, byteLen + 2));
						mem.writeU32(pDest + 4, pSrc);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}

			case 'RtlInitAnsiString': {
				const pDest = readArg(cpu, 0);
				const pSrc = readArg(cpu, 1);
				if (pDest !== 0) {
					if (pSrc === 0) {
						mem.writeU16(pDest + 0, 0);
						mem.writeU16(pDest + 2, 0);
						mem.writeU32(pDest + 4, 0);
					} else {
						const str = mem.readCString(pSrc);
						const byteLen = Math.min(0xfffe, str.length);
						mem.writeU16(pDest + 0, byteLen);
						mem.writeU16(pDest + 2, Math.min(0xffff, byteLen + 1));
						mem.writeU32(pDest + 4, pSrc);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}

			case 'RtlAnsiStringToUnicodeString': {
				const pDest = readArg(cpu, 0);
				const pSrc = readArg(cpu, 1);
				const allocDest = readArg(cpu, 2) !== 0;
				if (pDest === 0 || pSrc === 0) {
					returnStdcall(cpu, STATUS_INVALID_PARAMETER, 3);
					return true;
				}
				const text = readAnsiStringStruct(mem, pSrc);
				const byteLen = text.length * 2;
				const maxLen = byteLen + 2;
				let buf = mem.readU32(pDest + 4);
				if (allocDest) {
					buf = mem.heapAlloc(maxLen, true);
					if (buf === 0) {
						returnStdcall(cpu, STATUS_NO_MEMORY, 3);
						return true;
					}
					mem.writeU16(pDest + 2, maxLen);
					mem.writeU32(pDest + 4, buf);
				} else {
					const avail = mem.readU16(pDest + 2);
					if (buf === 0 || avail < maxLen) {
						returnStdcall(cpu, STATUS_BUFFER_OVERFLOW, 3);
						return true;
					}
				}
				mem.writeWString(buf, text);
				mem.writeU16(pDest + 0, byteLen);
				returnStdcall(cpu, STATUS_SUCCESS, 3);
				return true;
			}

			case 'RtlUnicodeStringToAnsiString': {
				const pDest = readArg(cpu, 0);
				const pSrc = readArg(cpu, 1);
				const allocDest = readArg(cpu, 2) !== 0;
				if (pDest === 0 || pSrc === 0) {
					returnStdcall(cpu, STATUS_INVALID_PARAMETER, 3);
					return true;
				}
				const text = readUnicodeStringStruct(mem, pSrc);
				const byteLen = text.length;
				const maxLen = byteLen + 1;
				let buf = mem.readU32(pDest + 4);
				if (allocDest) {
					buf = mem.heapAlloc(maxLen, true);
					if (buf === 0) {
						returnStdcall(cpu, STATUS_NO_MEMORY, 3);
						return true;
					}
					mem.writeU16(pDest + 2, maxLen);
					mem.writeU32(pDest + 4, buf);
				} else {
					const avail = mem.readU16(pDest + 2);
					if (buf === 0 || avail < maxLen) {
						returnStdcall(cpu, STATUS_BUFFER_OVERFLOW, 3);
						return true;
					}
				}
				mem.writeCString(buf, text);
				mem.writeU16(pDest + 0, byteLen);
				returnStdcall(cpu, STATUS_SUCCESS, 3);
				return true;
			}

			case 'RtlFreeUnicodeString': {
				const pUni = readArg(cpu, 0);
				if (pUni !== 0) {
					const buf = mem.readU32(pUni + 4);
					if (buf !== 0) mem.heapFree(buf);
					mem.writeU16(pUni + 0, 0);
					mem.writeU16(pUni + 2, 0);
					mem.writeU32(pUni + 4, 0);
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}

			case 'RtlEqualUnicodeString': {
				const s1 = readUnicodeStringStruct(mem, readArg(cpu, 0));
				const s2 = readUnicodeStringStruct(mem, readArg(cpu, 1));
				const ci = readArg(cpu, 2) !== 0;
				const eq = ci ? s1.toLowerCase() === s2.toLowerCase() : s1 === s2;
				returnStdcall(cpu, eq ? 1 : 0, 3);
				return true;
			}

			case 'RtlAllocateHeap': {
				const flags = readArg(cpu, 1);
				const size = readArg(cpu, 2);
				const ptr = mem.heapAlloc(size, (flags & 0x0000_0008) !== 0);
				returnStdcall(cpu, ptr, 3);
				return true;
			}

			case 'RtlReAllocateHeap': {
				const flags = readArg(cpu, 1);
				const oldPtr = readArg(cpu, 2);
				const newSize = readArg(cpu, 3);
				const zeroInit = (flags & 0x0000_0008) !== 0;
				const newPtr = mem.heapAlloc(newSize, zeroInit);
				if (newPtr !== 0 && oldPtr !== 0) {
					const oldSize = mem.heapSize(oldPtr);
					const copyLen = Math.min(oldSize, newSize);
					if (copyLen > 0) mem.writeBytes(newPtr, mem.readBytes(oldPtr, copyLen));
					mem.heapFree(oldPtr);
				}
				returnStdcall(cpu, newPtr, 4);
				return true;
			}

			case 'RtlFreeHeap': {
				const ptr = readArg(cpu, 2);
				const ok = ptr === 0 ? true : mem.heapFree(ptr);
				returnStdcall(cpu, ok ? 1 : 0, 3);
				return true;
			}

			case 'RtlSizeHeap': {
				const ptr = readArg(cpu, 2);
				returnStdcall(cpu, mem.heapSize(ptr), 3);
				return true;
			}

			case 'RtlZeroMemory': {
				const dst = readArg(cpu, 0);
				const len = readArg(cpu, 1);
				if (dst !== 0 && len > 0) mem.zero(dst, len);
				returnStdcall(cpu, 0, 2);
				return true;
			}

			case 'RtlMoveMemory':
			case 'RtlCopyMemory': {
				const dst = readArg(cpu, 0);
				const src = readArg(cpu, 1);
				const len = readArg(cpu, 2);
				if (dst !== 0 && src !== 0 && len > 0) {
					const bytes = mem.readBytes(src, len);
					mem.writeBytes(dst, bytes);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'RtlFillMemory': {
				const dst = readArg(cpu, 0);
				const len = readArg(cpu, 1);
				const fill = readArg(cpu, 2) & 0xff;
				if (dst !== 0 && len > 0) {
					const buf = new Uint8Array(len);
					buf.fill(fill);
					mem.writeBytes(dst, buf);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'RtlCompareMemory': {
				const s1 = readArg(cpu, 0);
				const s2 = readArg(cpu, 1);
				const len = readArg(cpu, 2);
				let matched = 0;
				if (s1 !== 0 && s2 !== 0 && len > 0) {
					const b1 = mem.readBytes(s1, len);
					const b2 = mem.readBytes(s2, len);
					while (matched < len && b1[matched] === b2[matched]) matched++;
				}
				returnStdcall(cpu, matched, 3);
				return true;
			}

			case 'RtlGetVersion': {
				const pInfo = readArg(cpu, 0);
				if (pInfo === 0) {
					returnStdcall(cpu, STATUS_INVALID_PARAMETER, 1);
					return true;
				}
				const structSize = mem.readU32(pInfo);
				const profile = WINDOWS_VERSION_PROFILES[kernel.registry.getWindowsVersionKey()];
				const buildNum = Number.parseInt(profile.buildNumber, 10) || 26100;
				mem.writeU32(pInfo + 4, profile.majorVersion);
				mem.writeU32(pInfo + 8, profile.minorVersion);
				mem.writeU32(pInfo + 12, buildNum);
				mem.writeU32(pInfo + 16, 2); // VER_PLATFORM_WIN32_NT
				mem.zero(pInfo + 20, 256);
				if (profile.csdVersion) mem.writeWString(pInfo + 20, profile.csdVersion, 128);
				if (structSize >= 284) {
					const spMatch = /Service Pack (\d+)/i.exec(profile.csdVersion);
					const spMajor = spMatch ? Number.parseInt(spMatch[1], 10) : 0;
					mem.writeU16(pInfo + 276, spMajor);
					mem.writeU16(pInfo + 278, 0);
					mem.writeU16(pInfo + 280, 0x0100); // VER_SUITE_SINGLEUSERTS
					mem.writeU8(pInfo + 282, 1); // VER_NT_WORKSTATION
					mem.writeU8(pInfo + 283, 0);
				}
				returnStdcall(cpu, STATUS_SUCCESS, 1);
				return true;
			}

			case 'RtlNtStatusToDosError': {
				const status = readArg(cpu, 0);
				returnStdcall(cpu, mapNtStatusToDosError(status), 1);
				return true;
			}

			case 'RtlGenRandom':
			case 'SystemFunction036': {
				const pBuf = readArg(cpu, 0);
				const len = readArg(cpu, 1);
				if (pBuf !== 0 && len > 0) {
					const buf = new Uint8Array(len);
					fillCryptoRandom(buf);
					mem.writeBytes(pBuf, buf);
				}
				returnStdcall(cpu, 1, 2);
				return true;
			}

			case 'RtlUnwind': {
				const retVal = readArg(cpu, 3);
				returnStdcall(cpu, retVal, 4);
				return true;
			}

			case 'RtlTimeToTimeFields': {
				const pTime = readArg(cpu, 0);
				const pFields = readArg(cpu, 1);
				if (pTime !== 0 && pFields !== 0) {
					const ft = mem.readU64(pTime);
					const ms = Number((ft - FILETIME_EPOCH_DIFF) / 10000n);
					const dt = new Date(ms);
					mem.writeU16(pFields + 0, dt.getUTCFullYear());
					mem.writeU16(pFields + 2, dt.getUTCMonth() + 1);
					mem.writeU16(pFields + 4, dt.getUTCDate());
					mem.writeU16(pFields + 6, dt.getUTCHours());
					mem.writeU16(pFields + 8, dt.getUTCMinutes());
					mem.writeU16(pFields + 10, dt.getUTCSeconds());
					mem.writeU16(pFields + 12, dt.getUTCMilliseconds());
					mem.writeU16(pFields + 14, dt.getUTCDay());
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}

			case 'RtlTimeToElapsedTimeFields': {
				const pTime = readArg(cpu, 0);
				const pFields = readArg(cpu, 1);
				if (pTime !== 0 && pFields !== 0) {
					const raw = mem.readI64(pTime);
					const totalMs = Number((raw < 0n ? -raw : raw) / 10000n);
					const ms = totalMs % 1000;
					const totalSec = Math.floor(totalMs / 1000);
					const sec = totalSec % 60;
					const totalMin = Math.floor(totalSec / 60);
					const min = totalMin % 60;
					const totalHr = Math.floor(totalMin / 60);
					const hr = totalHr % 24;
					const days = Math.floor(totalHr / 24);
					mem.writeU16(pFields + 0, 0);
					mem.writeU16(pFields + 2, 0);
					mem.writeU16(pFields + 4, days & 0xffff);
					mem.writeU16(pFields + 6, hr);
					mem.writeU16(pFields + 8, min);
					mem.writeU16(pFields + 10, sec);
					mem.writeU16(pFields + 12, ms);
					mem.writeU16(pFields + 14, 0);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}

			case 'RtlLargeIntegerToChar': {
				const pVal = readArg(cpu, 0);
				const baseArg = readArg(cpu, 1);
				const outLen = readArg(cpu, 2);
				const pStr = readArg(cpu, 3);
				if (pVal === 0 || pStr === 0) {
					returnStdcall(cpu, STATUS_INVALID_PARAMETER, 4);
					return true;
				}
				const base = baseArg === 0 ? 10 : baseArg;
				if (base !== 2 && base !== 8 && base !== 10 && base !== 16) {
					returnStdcall(cpu, STATUS_INVALID_PARAMETER, 4);
					return true;
				}
				const val = mem.readU64(pVal);
				const text = val.toString(base).toUpperCase();
				if (outLen < text.length + 1) {
					returnStdcall(cpu, STATUS_BUFFER_OVERFLOW, 4);
					return true;
				}
				mem.writeCString(pStr, text, outLen);
				returnStdcall(cpu, STATUS_SUCCESS, 4);
				return true;
			}

			case 'RtlUnicodeStringToInteger': {
				const pUni = readArg(cpu, 0);
				const baseArg = readArg(cpu, 1);
				const pOut = readArg(cpu, 2);
				if (pUni === 0 || pOut === 0) {
					returnStdcall(cpu, STATUS_INVALID_PARAMETER, 3);
					return true;
				}
				let s = readUnicodeStringStruct(mem, pUni).trim();
				let neg = false;
				if (s.startsWith('-')) {
					neg = true;
					s = s.slice(1);
				} else if (s.startsWith('+')) {
					s = s.slice(1);
				}
				let radix = baseArg;
				if (radix === 0) {
					if (s.startsWith('0x') || s.startsWith('0X')) {
						radix = 16;
						s = s.slice(2);
					} else if (s.startsWith('0b') || s.startsWith('0B')) {
						radix = 2;
						s = s.slice(2);
					} else if (s.startsWith('0o') || s.startsWith('0O')) {
						radix = 8;
						s = s.slice(2);
					} else {
						radix = 10;
					}
				}
				const parsed = Number.parseInt(s, radix);
				const val = Number.isNaN(parsed) ? 0 : neg ? -parsed : parsed;
				mem.writeU32(pOut, val >>> 0);
				returnStdcall(cpu, STATUS_SUCCESS, 3);
				return true;
			}

			case 'RtlAllocateAndInitializeSid': {
				const pAuth = readArg(cpu, 0);
				const subCount = readArg(cpu, 1) & 0xff;
				const pSidOut = readArg(cpu, 10);
				if (pAuth === 0 || pSidOut === 0 || subCount > 8) {
					returnStdcall(cpu, STATUS_INVALID_PARAMETER, 11);
					return true;
				}
				const sidSize = 8 + subCount * 4;
				const sidPtr = mem.heapAlloc(sidSize, true);
				if (sidPtr === 0) {
					returnStdcall(cpu, STATUS_NO_MEMORY, 11);
					return true;
				}
				mem.writeU8(sidPtr + 0, 1); // Revision
				mem.writeU8(sidPtr + 1, subCount);
				mem.writeBytes(sidPtr + 2, mem.readBytes(pAuth, 6));
				for (let i = 0; i < subCount; i++) {
					mem.writeU32(sidPtr + 8 + i * 4, readArg(cpu, 2 + i));
				}
				mem.writeU32(pSidOut, sidPtr);
				returnStdcall(cpu, STATUS_SUCCESS, 11);
				return true;
			}

			case 'RtlEqualSid': {
				const s1 = readArg(cpu, 0);
				const s2 = readArg(cpu, 1);
				if (s1 === 0 || s2 === 0) {
					returnStdcall(cpu, 0, 2);
					return true;
				}
				const rev1 = mem.readU8(s1);
				const rev2 = mem.readU8(s2);
				const cnt1 = mem.readU8(s1 + 1);
				const cnt2 = mem.readU8(s2 + 1);
				if (rev1 !== rev2 || cnt1 !== cnt2) {
					returnStdcall(cpu, 0, 2);
					return true;
				}
				const len = 8 + cnt1 * 4;
				const b1 = mem.readBytes(s1, len);
				const b2 = mem.readBytes(s2, len);
				let equal = 1;
				for (let i = 0; i < len; i++) {
					if (b1[i] !== b2[i]) {
						equal = 0;
						break;
					}
				}
				returnStdcall(cpu, equal, 2);
				return true;
			}

			case 'RtlFreeSid': {
				const sid = readArg(cpu, 0);
				if (sid !== 0) mem.heapFree(sid);
				returnStdcall(cpu, 0, 1);
				return true;
			}

			case 'RtlInitializeSid': {
				const sid = readArg(cpu, 0) >>> 0;
				const pAuth = readArg(cpu, 1) >>> 0;
				const subCount = readArg(cpu, 2) & 0xff;
				if (sid === 0 || pAuth === 0 || subCount > 15) {
					returnStdcall(cpu, STATUS_INVALID_PARAMETER, 3);
					return true;
				}
				mem.writeU8(sid + 0, 1);
				mem.writeU8(sid + 1, subCount);
				mem.writeBytes(sid + 2, mem.readBytes(pAuth, 6));
				for (let i = 0; i < subCount; i++) {
					mem.writeU32(sid + 8 + i * 4, 0);
				}
				returnStdcall(cpu, STATUS_SUCCESS, 3);
				return true;
			}

			case 'RtlValidSid': {
				const sid = readArg(cpu, 0) >>> 0;
				const valid = sid !== 0 && mem.readU8(sid) === 1 && mem.readU8(sid + 1) <= 15;
				returnStdcall(cpu, valid ? 1 : 0, 1);
				return true;
			}

			case 'RtlSubAuthoritySid': {
				const sid = readArg(cpu, 0) >>> 0;
				const idx = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, sid !== 0 ? (sid + 8 + idx * 4) >>> 0 : 0, 2);
				return true;
			}

			case 'RtlSubAuthorityCountSid': {
				const sid = readArg(cpu, 0) >>> 0;
				returnStdcall(cpu, sid !== 0 ? (sid + 1) >>> 0 : 0, 1);
				return true;
			}

			case 'RtlLengthSid': {
				const sid = readArg(cpu, 0) >>> 0;
				returnStdcall(cpu, sid !== 0 ? (8 + mem.readU8(sid + 1) * 4) >>> 0 : 0, 1);
				return true;
			}

			case 'RtlLengthRequiredSid': {
				const count = readArg(cpu, 0) & 0xff;
				returnStdcall(cpu, (8 + count * 4) >>> 0, 1);
				return true;
			}

			case 'RtlInitializeResource': {
				const resPtr = readArg(cpu, 0) >>> 0;
				if (resPtr !== 0) {
					// RTL_RESOURCE is 92 bytes on x86
					mem.zero(resPtr, 92);
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}

			case 'RtlAcquireResourceShared':
			case 'RtlAcquireResourceExclusive': {
				returnStdcall(cpu, 1, 2);
				return true;
			}

			case 'RtlReleaseResource':
			case 'RtlDeleteResource': {
				returnStdcall(cpu, 0, 1);
				return true;
			}

			case 'WinSqmSetDWORD':
			case 'WinSqmIncrementDWORD': {
				returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'WinSqmIsOptedIn': {
				returnStdcall(cpu, 0, 0);
				return true;
			}

			case 'VerSetConditionMask': {
				const lo = BigInt(readArg(cpu, 0) >>> 0);
				const hi = BigInt(readArg(cpu, 1) >>> 0);
				const typeMask = readArg(cpu, 2) >>> 0;
				const cond = BigInt(readArg(cpu, 3) & 0x07);
				let mask = (hi << 32n) | lo;
				if (typeMask !== 0 && cond !== 0n) {
					for (let bit = 0; bit < 8; bit++) {
						if ((typeMask & (1 << bit)) !== 0) {
							const shift = BigInt(bit * 3);
							mask = (mask & ~(7n << shift)) | (cond << shift);
						}
					}
				}
				cpu.edx = Number((mask >> 32n) & 0xffff_ffffn) >>> 0;
				returnStdcall(cpu, Number(mask & 0xffff_ffffn) >>> 0, 4);
				return true;
			}

			// --- 64-bit Math Helpers ---
			case '_allmul': {
				const a = BigInt.asIntN(64, (BigInt(readArg(cpu, 1) >>> 0) << 32n) | BigInt(readArg(cpu, 0) >>> 0));
				const b = BigInt.asIntN(64, (BigInt(readArg(cpu, 3) >>> 0) << 32n) | BigInt(readArg(cpu, 2) >>> 0));
				const res = BigInt.asUintN(64, a * b);
				cpu.edx = Number((res >> 32n) & 0xffff_ffffn) >>> 0;
				returnStdcall(cpu, Number(res & 0xffff_ffffn) >>> 0, 4);
				return true;
			}

			case '_alldiv': {
				const a = BigInt.asIntN(64, (BigInt(readArg(cpu, 1) >>> 0) << 32n) | BigInt(readArg(cpu, 0) >>> 0));
				const b = BigInt.asIntN(64, (BigInt(readArg(cpu, 3) >>> 0) << 32n) | BigInt(readArg(cpu, 2) >>> 0));
				const res = b === 0n ? 0n : BigInt.asUintN(64, a / b);
				cpu.edx = Number((res >> 32n) & 0xffff_ffffn) >>> 0;
				returnStdcall(cpu, Number(res & 0xffff_ffffn) >>> 0, 4);
				return true;
			}

			case '_allrem': {
				const a = BigInt.asIntN(64, (BigInt(readArg(cpu, 1) >>> 0) << 32n) | BigInt(readArg(cpu, 0) >>> 0));
				const b = BigInt.asIntN(64, (BigInt(readArg(cpu, 3) >>> 0) << 32n) | BigInt(readArg(cpu, 2) >>> 0));
				const res = b === 0n ? 0n : BigInt.asUintN(64, a % b);
				cpu.edx = Number((res >> 32n) & 0xffff_ffffn) >>> 0;
				returnStdcall(cpu, Number(res & 0xffff_ffffn) >>> 0, 4);
				return true;
			}

			case '_aulldiv': {
				const a = (BigInt(readArg(cpu, 1) >>> 0) << 32n) | BigInt(readArg(cpu, 0) >>> 0);
				const b = (BigInt(readArg(cpu, 3) >>> 0) << 32n) | BigInt(readArg(cpu, 2) >>> 0);
				const res = b === 0n ? 0n : BigInt.asUintN(64, a / b);
				cpu.edx = Number((res >> 32n) & 0xffff_ffffn) >>> 0;
				returnStdcall(cpu, Number(res & 0xffff_ffffn) >>> 0, 4);
				return true;
			}

			case '_aullrem': {
				const a = (BigInt(readArg(cpu, 1) >>> 0) << 32n) | BigInt(readArg(cpu, 0) >>> 0);
				const b = (BigInt(readArg(cpu, 3) >>> 0) << 32n) | BigInt(readArg(cpu, 2) >>> 0);
				const res = b === 0n ? 0n : BigInt.asUintN(64, a % b);
				cpu.edx = Number((res >> 32n) & 0xffff_ffffn) >>> 0;
				returnStdcall(cpu, Number(res & 0xffff_ffffn) >>> 0, 4);
				return true;
			}

			case '_allshl': {
				const shift = cpu.ecx & 0xff;
				const val = (BigInt(cpu.edx >>> 0) << 32n) | BigInt(cpu.eax >>> 0);
				const res = shift >= 64 ? 0n : BigInt.asUintN(64, val << BigInt(shift));
				cpu.edx = Number((res >> 32n) & 0xffff_ffffn) >>> 0;
				returnCdecl(cpu, Number(res & 0xffff_ffffn) >>> 0);
				return true;
			}

			case '_allshr': {
				const shift = cpu.ecx & 0xff;
				const val = BigInt.asIntN(64, (BigInt(cpu.edx >>> 0) << 32n) | BigInt(cpu.eax >>> 0));
				const res = shift >= 64 ? (val < 0n ? 0xffff_ffff_ffff_ffffn : 0n) : BigInt.asUintN(64, val >> BigInt(shift));
				cpu.edx = Number((res >> 32n) & 0xffff_ffffn) >>> 0;
				returnCdecl(cpu, Number(res & 0xffff_ffffn) >>> 0);
				return true;
			}

			case '_aullshr': {
				const shift = cpu.ecx & 0xff;
				const val = (BigInt(cpu.edx >>> 0) << 32n) | BigInt(cpu.eax >>> 0);
				const res = shift >= 64 ? 0n : BigInt.asUintN(64, val >> BigInt(shift));
				cpu.edx = Number((res >> 32n) & 0xffff_ffffn) >>> 0;
				returnCdecl(cpu, Number(res & 0xffff_ffffn) >>> 0);
				return true;
			}

			case '_chkstk': {
				const bytes = cpu.eax >>> 0;
				const retAddr = mem.readU32(cpu.esp);
				cpu.esp = (cpu.esp + 4 - bytes) >>> 0;
				cpu.eip = retAddr;
				return true;
			}

			// --- CRT Exports (cdecl) ---
			case '_wcsicmp': {
				const s1 = mem.readWString(readArg(cpu, 0)).toLowerCase();
				const s2 = mem.readWString(readArg(cpu, 1)).toLowerCase();
				returnCdecl(cpu, s1 < s2 ? -1 : s1 > s2 ? 1 : 0);
				return true;
			}

			case '_stricmp': {
				const s1 = mem.readCString(readArg(cpu, 0)).toLowerCase();
				const s2 = mem.readCString(readArg(cpu, 1)).toLowerCase();
				returnCdecl(cpu, s1 < s2 ? -1 : s1 > s2 ? 1 : 0);
				return true;
			}

			case 'memmove':
			case 'memcpy': {
				const dst = readArg(cpu, 0);
				const src = readArg(cpu, 1);
				const n = readArg(cpu, 2);
				if (dst !== 0 && src !== 0 && n > 0) {
					mem.writeBytes(dst, mem.readBytes(src, n));
				}
				returnCdecl(cpu, dst);
				return true;
			}

			case 'memset': {
				const dst = readArg(cpu, 0);
				const ch = readArg(cpu, 1) & 0xff;
				const n = readArg(cpu, 2);
				if (dst !== 0 && n > 0) {
					const buf = new Uint8Array(n);
					buf.fill(ch);
					mem.writeBytes(dst, buf);
				}
				returnCdecl(cpu, dst);
				return true;
			}

			case 'strchr': {
				const ptr = readArg(cpu, 0);
				const ch = readArg(cpu, 1) & 0xff;
				if (ptr === 0) {
					returnCdecl(cpu, 0);
					return true;
				}
				const s = mem.readCString(ptr);
				if (ch === 0) {
					returnCdecl(cpu, (ptr + s.length) >>> 0);
					return true;
				}
				const idx = s.indexOf(String.fromCharCode(ch));
				returnCdecl(cpu, idx >= 0 ? (ptr + idx) >>> 0 : 0);
				return true;
			}

			case 'strrchr': {
				const ptr = readArg(cpu, 0);
				const ch = readArg(cpu, 1) & 0xff;
				if (ptr === 0) {
					returnCdecl(cpu, 0);
					return true;
				}
				const s = mem.readCString(ptr);
				if (ch === 0) {
					returnCdecl(cpu, (ptr + s.length) >>> 0);
					return true;
				}
				const idx = s.lastIndexOf(String.fromCharCode(ch));
				returnCdecl(cpu, idx >= 0 ? (ptr + idx) >>> 0 : 0);
				return true;
			}

			case 'strlen': {
				const ptr = readArg(cpu, 0);
				returnCdecl(cpu, ptr === 0 ? 0 : mem.readCString(ptr).length);
				return true;
			}

			case 'wcslen': {
				const ptr = readArg(cpu, 0);
				returnCdecl(cpu, ptr === 0 ? 0 : mem.readWString(ptr).length);
				return true;
			}

			case 'wcscpy': {
				const dst = readArg(cpu, 0);
				const src = readArg(cpu, 1);
				if (dst !== 0 && src !== 0) {
					mem.writeWString(dst, mem.readWString(src));
				}
				returnCdecl(cpu, dst);
				return true;
			}

			case 'wcscat': {
				const dst = readArg(cpu, 0);
				const src = readArg(cpu, 1);
				if (dst !== 0 && src !== 0) {
					const cur = mem.readWString(dst);
					const add = mem.readWString(src);
					mem.writeWString(dst + cur.length * 2, add);
				}
				returnCdecl(cpu, dst);
				return true;
			}

			case 'wcsncpy': {
				const dst = readArg(cpu, 0);
				const src = readArg(cpu, 1);
				const n = readArg(cpu, 2);
				if (dst !== 0 && n > 0) {
					const s = src !== 0 ? mem.readWString(src, n) : '';
					for (let i = 0; i < n; i++) {
						mem.writeU16(dst + i * 2, i < s.length ? s.charCodeAt(i) : 0);
					}
				}
				returnCdecl(cpu, dst);
				return true;
			}

			default:
				return false;
		}
	}

	private dispatchDcomp(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'Ordinal#1046':
				// Win11 dcomp!Ordinal#1046(inPtr, outPtr) -> 2 stdcall args
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'Ordinal#1017':
			case 'DCompositionCreateDevice':
			case 'DCompositionCreateDevice2':
			case 'DCompositionCreateDevice3': {
				// HRESULT DCompositionCreateDevice(IDXGIDevice *dxgiDevice, REFIID iid, void **dcompositionDevice)
				const ppv = readArg(cpu, 2);
				if (this.imports && ppv !== 0) {
					const vt = this.getOrCreateComVtable(mem, 'IDCompositionDevice', [
						'QueryInterface',
						'AddRef',
						'Release',
						'Commit',
						'WaitForCommitCompletion',
						'GetFrameStatistics',
						'CreateTargetForHwnd',
						'CreateVisual',
					]);
					const obj = mem.heapAlloc(16, true);
					mem.writeU32(obj, vt);
					mem.writeU32(obj + 4, 1);
					mem.writeU32(ppv, obj);
					returnStdcall(cpu, S_OK, 3);
					return true;
				}
				if (ppv !== 0) mem.writeU32(ppv, 0);
				returnStdcall(cpu, 0x8000_4002, 3);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 2a. ole32.dll
	// =========================================================================
	private async dispatchOle32(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		kernel: NtKernel,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): Promise<boolean> {
		switch (fn) {
			case 'CoInitialize':
			case 'OleInitialize':
				this.comInitCount++;
				returnStdcall(cpu, S_OK, 1);
				return true;

			case 'CoInitializeEx':
				this.comInitCount++;
				returnStdcall(cpu, S_OK, 2);
				return true;

			case 'CoInitializeSecurity':
				returnStdcall(cpu, S_OK, 9);
				return true;

			case 'CoRegisterMessageFilter': {
				const lplpPrev = readArg(cpu, 1);
				if (lplpPrev !== 0) mem.writeU32(lplpPrev, 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}

			case 'CoDisconnectObject': {
				returnStdcall(cpu, S_OK, 2);
				return true;
			}

			case 'CoFreeUnusedLibraries': {
				returnStdcall(cpu, 0, 0);
				return true;
			}

			case 'CoFreeUnusedLibrariesEx': {
				returnStdcall(cpu, 0, 2);
				return true;
			}

			case 'CoLockObjectExternal': {
				returnStdcall(cpu, S_OK, 3);
				return true;
			}

			case 'OleFlushClipboard': {
				returnStdcall(cpu, S_OK, 0);
				return true;
			}

			case 'OleIsCurrentClipboard': {
				returnStdcall(cpu, 1, 1); // S_FALSE
				return true;
			}

			case 'RegisterDragDrop': {
				// HRESULT RegisterDragDrop(HWND hwnd, LPDROPTARGET pDropTarget)
				const hwnd = readArg(cpu, 0) >>> 0;
				const pDropTarget = readArg(cpu, 1) >>> 0;
				const hr = registerDropTarget(kernel, hwnd, pDropTarget);
				if (hr === S_OK && pDropTarget !== 0 && this.invokeStdcallCb) {
					const vt = mem.readU32(pDropTarget) >>> 0;
					const addRef = vt !== 0 ? (mem.readU32(vt + 4) >>> 0) : 0;
					if (addRef !== 0) await this.invokeStdcallCb(addRef, [pDropTarget]);
				}
				returnStdcall(cpu, hr, 2);
				return true;
			}

			case 'RevokeDragDrop': {
				// HRESULT RevokeDragDrop(HWND hwnd)
				const hwnd = readArg(cpu, 0) >>> 0;
				const prev = revokeDropTarget(kernel, hwnd);
				if (prev === 0x8004_0100 /* DRAGDROP_E_NOTREGISTERED */) {
					returnStdcall(cpu, prev, 1);
					return true;
				}
				if (prev !== 0 && this.invokeStdcallCb) {
					const vt = mem.readU32(prev) >>> 0;
					const release = vt !== 0 ? (mem.readU32(vt + 8) >>> 0) : 0;
					if (release !== 0) await this.invokeStdcallCb(release, [prev]);
				}
				returnStdcall(cpu, S_OK, 1);
				return true;
			}

			case 'CoUninitialize':
			case 'OleUninitialize':
				if (this.comInitCount > 0) this.comInitCount--;
				returnStdcall(cpu, 0, 0);
				return true;

			case 'CoRegisterClassObject': {
				// HRESULT CoRegisterClassObject(REFCLSID rclsid, LPUNKNOWN pUnk, DWORD dwClsContext, DWORD flags, LPDWORD lpdwRegister)
				const rclsid = readArg(cpu, 0);
				const pUnk = readArg(cpu, 1) >>> 0;
				const lpdwRegister = readArg(cpu, 4);
				if (rclsid !== 0 && pUnk !== 0) {
					const key = [
						(mem.readU32(rclsid) >>> 0).toString(16).padStart(8, '0'),
						(mem.readU32(rclsid + 4) >>> 0).toString(16).padStart(8, '0'),
						(mem.readU32(rclsid + 8) >>> 0).toString(16).padStart(8, '0'),
						(mem.readU32(rclsid + 12) >>> 0).toString(16).padStart(8, '0'),
					].join('-');
					const cookie = this.nextComClassCookie++;
					this.registeredClassFactories.set(key, { factory: pUnk, cookie });
					if (this.invokeStdcallCb) {
						const vt = mem.readU32(pUnk) >>> 0;
						const addRef = vt !== 0 ? (mem.readU32(vt + 4) >>> 0) : 0;
						if (addRef !== 0) await this.invokeStdcallCb(addRef, [pUnk]);
					}
					if (lpdwRegister !== 0) mem.writeU32(lpdwRegister, cookie);
					returnStdcall(cpu, S_OK, 5);
					return true;
				}
				if (lpdwRegister !== 0) mem.writeU32(lpdwRegister, 0);
				returnStdcall(cpu, 0x8007_0057, 5); // E_INVALIDARG
				return true;
			}

			case 'RoGetActivationFactory': {
				const hstr = readArg(cpu, 0) >>> 0;
				const ppFactory = readArg(cpu, 2) >>> 0;
				let className = '';
				if (hstr !== 0) {
					const len = mem.readU32((hstr + 4) >>> 0) >>> 0;
					const ptr = mem.readU32((hstr + 16) >>> 0) >>> 0;
					if (ptr !== 0 && len > 0 && len < 256) {
						className = mem.readWString(ptr, len);
					}
				}
				if (this.imports && ppFactory !== 0 && className === 'WindowsUdk.UI.Themes.SystemVisualTheme') {
					const vt = this.getOrCreateComVtable(mem, 'IWin11VisualTheme', [
						'QueryInterface', 'AddRef', 'Release',
						'GetIids', 'GetRuntimeClassName', 'GetTrustLevel',
						'Slot6', 'Slot7', 'Slot8', 'Slot9', 'Slot10', 'Slot11',
					]);
					const obj = mem.heapAlloc(16, true);
					mem.writeU32(obj, vt);
					mem.writeU32(obj + 4, 1);
					mem.writeU32(ppFactory, obj);
					returnStdcall(cpu, S_OK, 3);
					return true;
				}
				return false;
			}

			case 'RoGetAgileReference': {
				// HRESULT RoGetAgileReference(AgileReferenceOptions options, REFIID riid, IUnknown *pUnk, IAgileReference **ppAgileReference)
				const pUnk = readArg(cpu, 2) >>> 0;
				const ppAgile = readArg(cpu, 3);
				if (this.imports && pUnk !== 0 && ppAgile !== 0) {
					const vt = this.getOrCreateComVtable(mem, 'IAgileReference', [
						'QueryInterface',
						'AddRef',
						'Release',
						'Resolve',
					]);
					const obj = mem.heapAlloc(16, true);
					mem.writeU32(obj, vt);
					mem.writeU32(obj + 4, 1);
					mem.writeU32(obj + 8, pUnk);
					if (this.invokeStdcallCb) {
						const pvt = mem.readU32(pUnk) >>> 0;
						const addRef = pvt !== 0 ? (mem.readU32(pvt + 4) >>> 0) : 0;
						if (addRef !== 0) await this.invokeStdcallCb(addRef, [pUnk]);
					}
					mem.writeU32(ppAgile, obj);
					returnStdcall(cpu, S_OK, 4);
					return true;
				}
				if (ppAgile !== 0) mem.writeU32(ppAgile, 0);
				returnStdcall(cpu, 0x8007_0057, 4);
				return true;
			}

			case 'IAgileReference::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, self);
				const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IAgileReference::AddRef': {
				const self = readArg(cpu, 0);
				const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}
			case 'IAgileReference::Release': {
				const self = readArg(cpu, 0);
				const cur = self !== 0 ? mem.readU32(self + 4) : 1;
				const next = cur > 0 ? cur - 1 : 0;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}
			case 'IAgileReference::Resolve': {
				const self = readArg(cpu, 0);
				const riid = readArg(cpu, 1);
				const ppv = readArg(cpu, 2);
				const pUnk = self !== 0 ? (mem.readU32(self + 8) >>> 0) : 0;
				if (pUnk !== 0 && ppv !== 0 && this.invokeStdcallCb) {
					const pvt = mem.readU32(pUnk) >>> 0;
					const qi = pvt !== 0 ? (mem.readU32(pvt) >>> 0) : 0;
					if (qi !== 0) {
						const hr = await this.invokeStdcallCb(qi, [pUnk, riid, ppv]);
						returnStdcall(cpu, hr, 3);
						return true;
					}
				}
				if (ppv !== 0) mem.writeU32(ppv, 0);
				returnStdcall(cpu, E_FAIL, 3);
				return true;
			}

			case 'CoRevokeClassObject': {
				const cookie = readArg(cpu, 0) >>> 0;
				for (const [k, v] of this.registeredClassFactories) {
					if (v.cookie === cookie) {
						this.registeredClassFactories.delete(k);
						break;
					}
				}
				returnStdcall(cpu, S_OK, 1);
				return true;
			}

			case 'CoCreateInstance': {
				const rclsid = readArg(cpu, 0);
				const pUnkOuterArg = readArg(cpu, 1) >>> 0;
				const riidArg = readArg(cpu, 3);
				const ppv = readArg(cpu, 4);
				if (rclsid !== 0 && this.invokeStdcallCb) {
					const key = [
						(mem.readU32(rclsid) >>> 0).toString(16).padStart(8, '0'),
						(mem.readU32(rclsid + 4) >>> 0).toString(16).padStart(8, '0'),
						(mem.readU32(rclsid + 8) >>> 0).toString(16).padStart(8, '0'),
						(mem.readU32(rclsid + 12) >>> 0).toString(16).padStart(8, '0'),
					].join('-');
					const reg = this.registeredClassFactories.get(key);
					if (reg && reg.factory !== 0) {
						const vt = mem.readU32(reg.factory) >>> 0;
						const createInstance = vt !== 0 ? (mem.readU32(vt + 12) >>> 0) : 0; // IClassFactory::CreateInstance (slot 3)
						if (createInstance !== 0) {
							const hr = await this.invokeStdcallCb(createInstance, [reg.factory, pUnkOuterArg, riidArg, ppv]);
							returnStdcall(cpu, hr, 5);
							return true;
						}
					}
				}
				if (this.imports && isClsidDxDiagProvider(mem, rclsid)) {
					const vtable = this.getOrCreateComVtable(mem, 'IDxDiagProvider', [
						'QueryInterface',
						'AddRef',
						'Release',
						'Initialize',
						'GetRootContainer',
					]);
					const obj = mem.heapAlloc(16, true);
					mem.writeU32(obj, vtable);
					mem.writeU32(obj + 4, 1);
					if (ppv !== 0) mem.writeU32(ppv, obj);
					returnStdcall(cpu, S_OK, 5);
					return true;
				}
				if (this.imports && isClsidRebarBandSite(mem, rclsid)) {
					const pUnkOuter = readArg(cpu, 1);
					const vtable = this.getOrCreateComVtable(mem, 'IRebarBandSiteUnk', [
						'QueryInterface',
						'AddRef',
						'Release',
					]);
					const obj = mem.heapAlloc(16, true);
					mem.writeU32(obj, vtable);
					mem.writeU32(obj + 4, 1);
					mem.writeU32(obj + 8, pUnkOuter >>> 0);
					if (ppv !== 0) mem.writeU32(ppv, obj);
					returnStdcall(cpu, S_OK, 5);
					return true;
				}
				if (this.imports && isClsidBandSiteMenu(mem, rclsid)) {
					const vtable = this.getOrCreateComVtable(mem, 'IShellService', [
						'QueryInterface',
						'AddRef',
						'Release',
						'SetOwner',
						'Slot4',
						'Slot5',
						'Slot6',
						'Slot7',
					]);
					const obj = mem.heapAlloc(16, true);
					mem.writeU32(obj, vtable);
					mem.writeU32(obj + 4, 1);
					if (ppv !== 0) mem.writeU32(ppv, obj);
					returnStdcall(cpu, S_OK, 5);
					return true;
				}
				if (this.imports && rclsid !== 0 && (mem.readU32(rclsid) >>> 0) === 0x6162_5667) {
					// Win8.1 CTray immersive shell helper ({61625667-893E-4707-B925-A82B528C00B8})
					const vt = this.getOrCreateComVtable(mem, 'IWin81TrayHelper', [
						'QueryInterface', 'AddRef', 'Release',
						'Slot3', 'Slot4', 'Slot5', 'Slot6', 'Slot7', 'Slot8', 'Slot9', 'Slot10',
					]);
					const obj = mem.heapAlloc(16, true);
					mem.writeU32(obj, vt);
					mem.writeU32(obj + 4, 1);
					if (ppv !== 0) mem.writeU32(ppv, obj);
					returnStdcall(cpu, S_OK, 5);
					return true;
				}
				if (this.imports && rclsid !== 0 && (mem.readU32(rclsid) >>> 0) === 0x90aa_3a4e) {
					// CLSID_StartMenuPin / TaskbarPinnedList ({90AA3A4E-1CBA-4233-B8BB-535773D48449})
					const vt = this.getOrCreateComVtable(mem, 'IWin11StartPin', [
						'QueryInterface', 'AddRef', 'Release',
						'Slot3', 'Slot4', 'Slot5', 'Slot6', 'Slot7', 'Slot8',
						'Slot9', 'Slot10', 'Slot11', 'Slot12', 'Slot13', 'Slot14',
						'Slot15', 'Slot16', 'Slot17', 'Slot18', 'Slot19',
					]);
					const obj = mem.heapAlloc(16, true);
					mem.writeU32(obj, vt);
					mem.writeU32(obj + 4, 1);
					if (ppv !== 0) mem.writeU32(ppv, obj);
					returnStdcall(cpu, S_OK, 5);
					return true;
				}
				if (this.imports && isClsidShellDesktop(mem, rclsid)) {
					const vtable = this.getOrCreateComVtable(mem, 'IShellFolder', [
						'QueryInterface',
						'AddRef',
						'Release',
						'ParseDisplayName',
						'EnumObjects',
						'BindToObject',
						'BindToStorage',
						'CompareIDs',
						'CreateViewObject',
						'GetAttributesOf',
						'GetUIObjectOf',
						'GetDisplayNameOf',
						'SetNameOf',
					]);
					const obj = mem.heapAlloc(16, true);
					mem.writeU32(obj, vtable);
					mem.writeU32(obj + 4, 1);
					if (ppv !== 0) mem.writeU32(ppv, obj);
					returnStdcall(cpu, S_OK, 5);
					return true;
				}
				if (this.inprocActivator && rclsid !== 0 && (readArg(cpu, 2) & 0x1) !== 0) { // CLSCTX_INPROC_SERVER
					returnStdcall(cpu, await this.inprocActivator.createInstance(rclsid, pUnkOuterArg, riidArg, ppv), 5);
					return true;
				}
				if (ppv !== 0) mem.writeU32(ppv, 0);
				returnStdcall(cpu, REGDB_E_CLASSNOTREG, 5);
				return true;
			}

			case 'IDCompositionDevice::QueryInterface':
			case 'IDCompositionTarget::QueryInterface':
			case 'IDCompositionVisual::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, self);
				const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDCompositionDevice::AddRef':
			case 'IDCompositionTarget::AddRef':
			case 'IDCompositionVisual::AddRef': {
				const self = readArg(cpu, 0);
				const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}
			case 'IDCompositionDevice::Release':
			case 'IDCompositionTarget::Release':
			case 'IDCompositionVisual::Release': {
				const self = readArg(cpu, 0);
				const cur = self !== 0 ? mem.readU32(self + 4) : 1;
				const next = cur > 0 ? cur - 1 : 0;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}
			case 'IDCompositionDevice::Commit':
			case 'IDCompositionDevice::WaitForCommitCompletion':
				returnStdcall(cpu, S_OK, 1);
				return true;
			case 'IDCompositionDevice::GetFrameStatistics':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'IDCompositionDevice::CreateTargetForHwnd': {
				const ppTarget = readArg(cpu, 3);
				if (this.imports && ppTarget !== 0) {
					const vt = this.getOrCreateComVtable(mem, 'IDCompositionTarget', [
						'QueryInterface', 'AddRef', 'Release', 'SetRoot',
					]);
					const o = mem.heapAlloc(16, true);
					mem.writeU32(o, vt);
					mem.writeU32(o + 4, 1);
					mem.writeU32(ppTarget, o);
				}
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'IDCompositionDevice::CreateVisual': {
				const ppVis = readArg(cpu, 1);
				if (this.imports && ppVis !== 0) {
					const vt = this.getOrCreateComVtable(mem, 'IDCompositionVisual', [
						'QueryInterface', 'AddRef', 'Release',
						'SetOffsetX', 'SetOffsetXAnim', 'SetOffsetY', 'SetOffsetYAnim',
						'SetTransform', 'SetTransformMat', 'SetTransformParent',
						'SetEffect', 'SetBitmapInterpolationMode', 'SetBorderMode',
						'SetClip', 'SetClipRect', 'SetContent', 'AddVisual', 'RemoveVisual', 'RemoveAllVisuals',
					]);
					const o = mem.heapAlloc(16, true);
					mem.writeU32(o, vt);
					mem.writeU32(o + 4, 1);
					mem.writeU32(ppVis, o);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDCompositionTarget::SetRoot':
			case 'IDCompositionVisual::SetOffsetX':
			case 'IDCompositionVisual::SetOffsetXAnim':
			case 'IDCompositionVisual::SetOffsetY':
			case 'IDCompositionVisual::SetOffsetYAnim':
			case 'IDCompositionVisual::SetTransform':
			case 'IDCompositionVisual::SetTransformMat':
			case 'IDCompositionVisual::SetTransformParent':
			case 'IDCompositionVisual::SetEffect':
			case 'IDCompositionVisual::SetBitmapInterpolationMode':
			case 'IDCompositionVisual::SetBorderMode':
			case 'IDCompositionVisual::SetClip':
			case 'IDCompositionVisual::SetClipRect':
			case 'IDCompositionVisual::SetContent':
			case 'IDCompositionVisual::RemoveVisual':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'IDCompositionVisual::AddVisual':
				returnStdcall(cpu, S_OK, 4);
				return true;
			case 'IDCompositionVisual::RemoveAllVisuals':
				returnStdcall(cpu, S_OK, 1);
				return true;

			case 'IWin11VisualTheme::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, self);
				const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IWin11VisualTheme::AddRef': {
				const self = readArg(cpu, 0);
				const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}
			case 'IWin11VisualTheme::Release': {
				const self = readArg(cpu, 0);
				const cur = self !== 0 ? mem.readU32(self + 4) : 1;
				const next = cur > 0 ? cur - 1 : 0;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}
			case 'IWin11VisualTheme::GetIids':
				returnStdcall(cpu, 0x8000_4001, 3);
				return true;
			case 'IWin11VisualTheme::GetRuntimeClassName':
			case 'IWin11VisualTheme::GetTrustLevel':
				returnStdcall(cpu, 0x8000_4001, 2);
				return true;
			case 'IWin11VisualTheme::Slot6':
			case 'IWin11VisualTheme::Slot7':
			case 'IWin11VisualTheme::Slot8':
			case 'IWin11VisualTheme::Slot9':
			case 'IWin11VisualTheme::Slot10':
			case 'IWin11VisualTheme::Slot11': {
				const outPtr = readArg(cpu, 1);
				if (outPtr !== 0) mem.writeU32(outPtr, 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}

			case 'IWin81TrayHelper::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, self);
				const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IWin81TrayHelper::AddRef': {
				const self = readArg(cpu, 0);
				const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}
			case 'IWin81TrayHelper::Release': {
				const self = readArg(cpu, 0);
				const cur = self !== 0 ? mem.readU32(self + 4) : 1;
				const next = cur > 0 ? cur - 1 : 0;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}
			case 'IWin81TrayHelper::Slot3':
			case 'IWin81TrayHelper::Slot7':
				returnStdcall(cpu, S_OK, 4);
				return true;
			case 'IWin81TrayHelper::Slot4':
			case 'IWin81TrayHelper::Slot5':
			case 'IWin81TrayHelper::Slot6':
			case 'IWin81TrayHelper::Slot8':
			case 'IWin81TrayHelper::Slot9':
			case 'IWin81TrayHelper::Slot10':
				returnStdcall(cpu, S_OK, 2);
				return true;

			case 'IWin11StartPin::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, self);
				const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IWin11StartPin::AddRef': {
				const self = readArg(cpu, 0);
				const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}
			case 'IWin11StartPin::Release': {
				const self = readArg(cpu, 0);
				const cur = self !== 0 ? mem.readU32(self + 4) : 1;
				const next = cur > 0 ? cur - 1 : 0;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}
			case 'IWin11StartPin::Slot15': {
				const outPtr = readArg(cpu, 2);
				if (outPtr !== 0) mem.writeU32(outPtr, 0);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IWin11StartPin::Slot16':
				// IPinnedList3::Modify(this, unpin, pin, caller) -> 4 args
				returnStdcall(cpu, S_OK, 4);
				return true;
			case 'IWin11StartPin::Slot18':
				returnStdcall(cpu, S_OK, 3);
				return true;
			case 'IWin11StartPin::Slot19': {
				const outPtr = readArg(cpu, 1);
				if (outPtr !== 0) mem.writeU32(outPtr, 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IWin11StartPin::Slot3': {
				// IPinnedList3::EnumObjects(this, ppenum) -> empty IEnumFullIDList
				const ppenum = readArg(cpu, 1);
				if (this.imports && ppenum !== 0) {
					const vt = this.getOrCreateComVtable(mem, 'IEnumFullIDList', [
						'QueryInterface', 'AddRef', 'Release',
						'Next', 'Skip', 'Reset', 'Clone',
					]);
					const obj = mem.heapAlloc(16, true);
					mem.writeU32(obj, vt);
					mem.writeU32(obj + 4, 1);
					mem.writeU32(ppenum, obj);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IEnumFullIDList::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, self);
				const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IEnumFullIDList::AddRef': {
				const self = readArg(cpu, 0);
				const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}
			case 'IEnumFullIDList::Release': {
				const self = readArg(cpu, 0);
				const cur = self !== 0 ? mem.readU32(self + 4) : 1;
				const next = cur > 0 ? cur - 1 : 0;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}
			case 'IEnumFullIDList::Next': {
				const pceltFetched = readArg(cpu, 3);
				if (pceltFetched !== 0) mem.writeU32(pceltFetched, 0);
				returnStdcall(cpu, S_FALSE, 4);
				return true;
			}
			case 'IEnumFullIDList::Skip':
				returnStdcall(cpu, S_FALSE, 2);
				return true;
			case 'IEnumFullIDList::Reset':
				returnStdcall(cpu, S_OK, 1);
				return true;
			case 'IEnumFullIDList::Clone': {
				const pp = readArg(cpu, 1);
				if (pp !== 0) mem.writeU32(pp, 0);
				returnStdcall(cpu, 0x8000_4001, 2); // E_NOTIMPL
				return true;
			}
			case 'IWin11StartPin::Slot4':
			case 'IWin11StartPin::Slot5':
			case 'IWin11StartPin::Slot6':
			case 'IWin11StartPin::Slot7':
			case 'IWin11StartPin::Slot8':
			case 'IWin11StartPin::Slot9':
			case 'IWin11StartPin::Slot10':
			case 'IWin11StartPin::Slot11':
			case 'IWin11StartPin::Slot12':
			case 'IWin11StartPin::Slot13':
			case 'IWin11StartPin::Slot14':
			case 'IWin11StartPin::Slot17':
				returnStdcall(cpu, S_OK, 2);
				return true;

			case 'IShellService::QueryInterface': {
				const self = readArg(cpu, 0);
				const riid = readArg(cpu, 1);
				const ppv = readArg(cpu, 2);
				const d1 = riid !== 0 ? (mem.readU32(riid) >>> 0) : 0;
				if (d1 === 0x0000_0000 || d1 === 0xbcfc_e0a0 || d1 === 0x5836_fb00 || d1 === 0x8d79_a7d3) {
					if (ppv !== 0) mem.writeU32(ppv, self);
					const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
					if (self !== 0) mem.writeU32(self + 4, next);
					returnStdcall(cpu, S_OK, 3);
					return true;
				}
				if (ppv !== 0) mem.writeU32(ppv, 0);
				returnStdcall(cpu, 0x8000_4002, 3); // E_NOINTERFACE
				return true;
			}
			case 'IShellService::AddRef':
			case 'IShellFolder::AddRef':
			case 'IShellView::AddRef': {
				const self = readArg(cpu, 0);
				const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}
			case 'IShellService::Release':
			case 'IShellFolder::Release':
			case 'IShellView::Release': {
				const self = readArg(cpu, 0);
				const cur = self !== 0 ? mem.readU32(self + 4) : 1;
				const next = cur > 0 ? cur - 1 : 0;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}
			case 'IShellService::SetOwner':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'IShellService::Slot4':
			case 'IShellService::Slot5':
			case 'IShellService::Slot6':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'IShellService::Slot7':
				returnStdcall(cpu, S_OK, 4);
				return true;

			case 'IShellFolder::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, self);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IShellFolder::ParseDisplayName':
				returnStdcall(cpu, E_FAIL, 7);
				return true;
			case 'IShellFolder::EnumObjects': {
				const ppenum = readArg(cpu, 3);
				if (ppenum !== 0) mem.writeU32(ppenum, 0);
				returnStdcall(cpu, S_FALSE, 4);
				return true;
			}
			case 'IShellFolder::BindToObject':
			case 'IShellFolder::BindToStorage': {
				const ppv = readArg(cpu, 4);
				if (ppv !== 0) mem.writeU32(ppv, 0);
				returnStdcall(cpu, E_FAIL, 5);
				return true;
			}
			case 'IShellFolder::CompareIDs':
				returnStdcall(cpu, S_OK, 4);
				return true;
			case 'IShellFolder::CreateViewObject': {
				const ppv = readArg(cpu, 3);
				if (this.imports && ppv !== 0) {
					const vt = this.getOrCreateComVtable(mem, 'IShellView', [
						'QueryInterface', 'AddRef', 'Release',
						'GetWindow', 'ContextSensitiveHelp',
						'TranslateAccelerator', 'EnableModeless', 'UIActivate',
						'Refresh', 'CreateViewWindow', 'DestroyViewWindow',
						'GetCurrentInfo', 'AddPropertySheetPages', 'SaveViewState',
						'SelectItem', 'GetItemObject',
					]);
					const sv = mem.heapAlloc(16, true);
					mem.writeU32(sv, vt);
					mem.writeU32(sv + 4, 1);
					mem.writeU32(ppv, sv);
					returnStdcall(cpu, S_OK, 4);
					return true;
				}
				if (ppv !== 0) mem.writeU32(ppv, 0);
				returnStdcall(cpu, E_FAIL, 4);
				return true;
			}
			case 'IShellFolder::GetAttributesOf':
				returnStdcall(cpu, S_OK, 4);
				return true;
			case 'IShellFolder::GetUIObjectOf': {
				const ppv = readArg(cpu, 6);
				if (ppv !== 0) mem.writeU32(ppv, 0);
				returnStdcall(cpu, E_FAIL, 7);
				return true;
			}
			case 'IShellFolder::GetDisplayNameOf':
				returnStdcall(cpu, E_FAIL, 4);
				return true;
			case 'IShellFolder::SetNameOf':
				returnStdcall(cpu, E_FAIL, 6);
				return true;

			case 'IShellView::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, self);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IShellView::GetWindow': {
				const phwnd = readArg(cpu, 1);
				if (phwnd !== 0) mem.writeU32(phwnd, 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IShellView::ContextSensitiveHelp':
			case 'IShellView::TranslateAccelerator':
			case 'IShellView::EnableModeless':
			case 'IShellView::UIActivate':
			case 'IShellView::GetCurrentInfo':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'IShellView::Refresh':
			case 'IShellView::DestroyViewWindow':
			case 'IShellView::SaveViewState':
				returnStdcall(cpu, S_OK, 1);
				return true;
			case 'IShellView::CreateViewWindow': {
				const phwnd = readArg(cpu, 5);
				if (phwnd !== 0) mem.writeU32(phwnd, 0x0001_0010);
				returnStdcall(cpu, S_OK, 6);
				return true;
			}
			case 'IShellView::AddPropertySheetPages':
				returnStdcall(cpu, S_OK, 4);
				return true;
			case 'IShellView::SelectItem':
				returnStdcall(cpu, S_OK, 3);
				return true;
			case 'IShellView::GetItemObject': {
				const ppv = readArg(cpu, 3);
				if (ppv !== 0) mem.writeU32(ppv, 0);
				returnStdcall(cpu, E_FAIL, 4);
				return true;
			}

			case 'IRebarBandSiteUnk::QueryInterface':
			case 'IBandSite::QueryInterface':
			case 'IObjectWithSite::QueryInterface':
			case 'IWinEventHandler::QueryInterface':
			case 'IDeskBarClient::QueryInterface':
			case 'IOleCommandTarget::QueryInterface':
			case 'IServiceProvider::QueryInterface': {
				const self = readArg(cpu, 0);
				const riid = readArg(cpu, 1);
				const ppv = readArg(cpu, 2);
				const pUnkOuter = self !== 0 ? (mem.readU32(self + 8) >>> 0) : 0;
				const d1 = riid !== 0 ? (mem.readU32(riid) >>> 0) : 0;
				if (!this.imports || ppv === 0) {
					if (ppv !== 0) mem.writeU32(ppv, 0);
					returnStdcall(cpu, 0x8000_4002, 3); // E_NOINTERFACE
					return true;
				}
				const makeStub = (iface: string, methods: string[]): number => {
					const vt = this.getOrCreateComVtable(mem, iface, ['QueryInterface', 'AddRef', 'Release', ...methods]);
					const o = mem.heapAlloc(16, true);
					mem.writeU32(o, vt);
					mem.writeU32(o + 4, 1);
					mem.writeU32(o + 8, pUnkOuter >>> 0);
					return o;
				};
				let outObj = 0;
				let isDelegatingIface = false;
				if (d1 === 0x0000_0000) {
					// IID_IUnknown
					outObj = self;
				} else if (d1 === 0x4cf5_04b0) {
					// IID_IBandSite
					isDelegatingIface = true;
					outObj = makeStub('IBandSite', [
						'AddBand', 'EnumBands', 'QueryBand', 'SetBandState',
						'RemoveBand', 'GetBandObject', 'SetBandSiteInfo', 'GetBandSiteInfo',
					]);
				} else if (d1 === 0xfc48_01a3) {
					// IID_IObjectWithSite
					isDelegatingIface = true;
					outObj = makeStub('IObjectWithSite', ['SetSite', 'GetSite']);
				} else if (d1 === 0xea5f_2d61) {
					// IID_IWinEventHandler
					isDelegatingIface = true;
					outObj = makeStub('IWinEventHandler', ['OnWinEvent', 'IsWindowOwner']);
				} else if (d1 === 0xeb0f_e175 || d1 === 0x0000_0114) {
					// IID_IDeskBarClient or IID_IOleWindow
					isDelegatingIface = true;
					outObj = makeStub('IDeskBarClient', [
						'GetWindow', 'ContextSensitiveHelp', 'SetDeskBarSite',
						'SetModeDBC', 'UIActivateDBC', 'GetSize',
					]);
				} else if (d1 === 0xb722_bccb) {
					// IID_IOleCommandTarget
					isDelegatingIface = true;
					outObj = makeStub('IOleCommandTarget', ['QueryStatus', 'Exec']);
				} else if (d1 === 0x6d51_40c1) {
					// IID_IServiceProvider
					isDelegatingIface = true;
					outObj = makeStub('IServiceProvider', ['QueryService']);
				}
				if (outObj !== 0) {
					if (isDelegatingIface && pUnkOuter !== 0 && this.invokeStdcallCb) {
						// COM aggregation rule: non-IUnknown QI on inner object AddRefs pUnkOuter
						const outerVt = mem.readU32(pUnkOuter) >>> 0;
						const outerAddRef = outerVt !== 0 ? (mem.readU32(outerVt + 4) >>> 0) : 0;
						if (outerAddRef !== 0) {
							await this.invokeStdcallCb(outerAddRef, [pUnkOuter]);
						}
					}
					mem.writeU32(ppv, outObj);
					returnStdcall(cpu, S_OK, 3);
					return true;
				}
				mem.writeU32(ppv, 0);
				returnStdcall(cpu, 0x8000_4002, 3); // E_NOINTERFACE
				return true;
			}

			case 'IRebarBandSiteUnk::AddRef': {
				const self = readArg(cpu, 0);
				const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}

			case 'IBandSite::AddRef':
			case 'IObjectWithSite::AddRef':
			case 'IWinEventHandler::AddRef':
			case 'IDeskBarClient::AddRef':
			case 'IOleCommandTarget::AddRef':
			case 'IServiceProvider::AddRef': {
				const self = readArg(cpu, 0);
				const pUnkOuter = self !== 0 ? (mem.readU32(self + 8) >>> 0) : 0;
				if (pUnkOuter !== 0 && this.invokeStdcallCb) {
					const outerVt = mem.readU32(pUnkOuter) >>> 0;
					const outerAddRef = outerVt !== 0 ? (mem.readU32(outerVt + 4) >>> 0) : 0;
					if (outerAddRef !== 0) {
						const res = await this.invokeStdcallCb(outerAddRef, [pUnkOuter]);
						returnStdcall(cpu, res, 1);
						return true;
					}
				}
				const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}

			case 'IRebarBandSiteUnk::Release': {
				const self = readArg(cpu, 0);
				const cur = self !== 0 ? mem.readU32(self + 4) : 1;
				const next = cur > 0 ? cur - 1 : 0;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}

			case 'IBandSite::Release':
			case 'IObjectWithSite::Release':
			case 'IWinEventHandler::Release':
			case 'IDeskBarClient::Release':
			case 'IOleCommandTarget::Release':
			case 'IServiceProvider::Release': {
				const self = readArg(cpu, 0);
				const pUnkOuter = self !== 0 ? (mem.readU32(self + 8) >>> 0) : 0;
				if (pUnkOuter !== 0 && this.invokeStdcallCb) {
					const outerVt = mem.readU32(pUnkOuter) >>> 0;
					const outerRelease = outerVt !== 0 ? (mem.readU32(outerVt + 8) >>> 0) : 0;
					if (outerRelease !== 0) {
						const res = await this.invokeStdcallCb(outerRelease, [pUnkOuter]);
						returnStdcall(cpu, res, 1);
						return true;
					}
				}
				const cur = self !== 0 ? mem.readU32(self + 4) : 1;
				const next = cur > 0 ? cur - 1 : 0;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}

			case 'IBandSite::AddBand': {
				const self = readArg(cpu, 0);
				const punk = readArg(cpu, 1) >>> 0;
				const key = (self !== 0 ? (mem.readU32(self + 8) >>> 0) : 0) || self;
				let bands = this.bandSiteBands.get(key);
				if (!bands) {
					bands = [];
					this.bandSiteBands.set(key, bands);
				}
				bands.push(punk);
				if (punk !== 0 && this.invokeStdcallCb) {
					const vt = mem.readU32(punk) >>> 0;
					const qi = vt !== 0 ? (mem.readU32(vt) >>> 0) : 0;
					const addRef = vt !== 0 ? (mem.readU32(vt + 4) >>> 0) : 0;
					if (addRef !== 0) await this.invokeStdcallCb(addRef, [punk]);
					if (qi !== 0) {
						// Real CRebarBandSite::AddBand calls IObjectWithSite::SetSite(pBandSite) on the band
						const scratch = mem.heapAlloc(24, true);
						// IID_IObjectWithSite = {FC4801A3-2BA9-11CF-A229-00AA003D7352}
						mem.writeU32(scratch + 0, 0xfc48_01a3);
						mem.writeU16(scratch + 4, 0x2ba9);
						mem.writeU16(scratch + 6, 0x11cf);
						mem.writeU8(scratch + 8, 0xa2);
						mem.writeU8(scratch + 9, 0x29);
						mem.writeU8(scratch + 10, 0x00);
						mem.writeU8(scratch + 11, 0xaa);
						mem.writeU8(scratch + 12, 0x00);
						mem.writeU8(scratch + 13, 0x3d);
						mem.writeU8(scratch + 14, 0x73);
						mem.writeU8(scratch + 15, 0x52);
						const hrQi = await this.invokeStdcallCb(qi, [punk, scratch, scratch + 16]);
						const pows = hrQi === 0 ? (mem.readU32(scratch + 16) >>> 0) : 0;
						mem.heapFree(scratch);
						if (pows !== 0) {
							const owsVt = mem.readU32(pows) >>> 0;
							const setSite = owsVt !== 0 ? (mem.readU32(owsVt + 12) >>> 0) : 0;
							const rel = owsVt !== 0 ? (mem.readU32(owsVt + 8) >>> 0) : 0;
							if (setSite !== 0) await this.invokeStdcallCb(setSite, [pows, key]);
							if (rel !== 0) await this.invokeStdcallCb(rel, [pows]);
						}
					}
				}
				returnStdcall(cpu, bands.length, 2);
				return true;
			}
			case 'IBandSite::EnumBands': {
				const self = readArg(cpu, 0);
				const uBand = readArg(cpu, 1) >>> 0;
				const pdwBandID = readArg(cpu, 2);
				const key = (self !== 0 ? (mem.readU32(self + 8) >>> 0) : 0) || self;
				const bands = this.bandSiteBands.get(key) ?? [];
				if (uBand === 0xffff_ffff) {
					returnStdcall(cpu, bands.length, 3);
					return true;
				}
				if (uBand < bands.length && bands[uBand] !== 0) {
					if (pdwBandID !== 0) mem.writeU32(pdwBandID, uBand + 1);
					returnStdcall(cpu, S_OK, 3);
					return true;
				}
				returnStdcall(cpu, E_FAIL, 3);
				return true;
			}
			case 'IBandSite::QueryBand':
				returnStdcall(cpu, E_FAIL, 6);
				return true;
			case 'IBandSite::SetBandState':
				returnStdcall(cpu, S_OK, 4);
				return true;
			case 'IBandSite::RemoveBand': {
				const self = readArg(cpu, 0);
				const dwBandID = readArg(cpu, 1) >>> 0;
				const key = (self !== 0 ? (mem.readU32(self + 8) >>> 0) : 0) || self;
				const bands = this.bandSiteBands.get(key);
				if (bands && dwBandID >= 1 && dwBandID <= bands.length) {
					bands[dwBandID - 1] = 0;
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IBandSite::SetBandSiteInfo':
			case 'IBandSite::GetBandSiteInfo':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'IBandSite::GetBandObject': {
				const self = readArg(cpu, 0);
				const dwBandID = readArg(cpu, 1) >>> 0;
				const riid = readArg(cpu, 2);
				const ppv = readArg(cpu, 3);
				if (ppv !== 0) mem.writeU32(ppv, 0);
				const key = (self !== 0 ? (mem.readU32(self + 8) >>> 0) : 0) || self;
				const bands = this.bandSiteBands.get(key);
				const punk = bands && dwBandID >= 1 && dwBandID <= bands.length ? bands[dwBandID - 1] : 0;
				if (punk !== 0 && this.invokeStdcallCb) {
					const vt = mem.readU32(punk) >>> 0;
					const qi = vt !== 0 ? (mem.readU32(vt) >>> 0) : 0;
					if (qi !== 0) {
						const hr = await this.invokeStdcallCb(qi, [punk, riid, ppv]);
						returnStdcall(cpu, hr, 4);
						return true;
					}
				}
				returnStdcall(cpu, E_FAIL, 4);
				return true;
			}
			case 'IObjectWithSite::SetSite':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'IObjectWithSite::GetSite': {
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, 0);
				returnStdcall(cpu, E_FAIL, 3);
				return true;
			}
			case 'IWinEventHandler::OnWinEvent': {
				const plRes = readArg(cpu, 5);
				if (plRes !== 0) mem.writeU32(plRes, 0);
				returnStdcall(cpu, S_OK, 6);
				return true;
			}
			case 'IWinEventHandler::IsWindowOwner':
				returnStdcall(cpu, S_FALSE, 2);
				return true;
			case 'IDeskBarClient::GetWindow': {
				// the band site's rebar: bands (the 9x to XP task switcher, Quick
				// Launch) create their windows as its children. A made-up handle
				// here left MSTaskSwWClass parented to no window, so it rendered as
				// a stray top-level strip at the top of the desktop.
				const self = readArg(cpu, 0);
				const phwnd = readArg(cpu, 1);
				const key = (self !== 0 ? (mem.readU32(self + 8) >>> 0) : 0) || self;
				if (phwnd !== 0) mem.writeU32(phwnd, this.bandSiteRebars.get(key) ?? 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDeskBarClient::SetDeskBarSite': {
				const self = readArg(cpu, 0);
				const punkSite = readArg(cpu, 1) >>> 0;
				const key = (self !== 0 ? (mem.readU32(self + 8) >>> 0) : 0) || self;
				if (punkSite !== 0 && !this.bandSiteRebars.has(key) && this.invokeStdcallCb && this.imports) {
					const parent = await this.oleWindowOf(mem, punkSite);
					if (parent !== 0) {
						const rebar = await this.createGuestChildWindow(mem, 'ReBarWindow32', parent, 0x5600_064c);
						if (rebar !== 0) this.bandSiteRebars.set(key, rebar);
					}
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDeskBarClient::ContextSensitiveHelp':
			case 'IDeskBarClient::SetModeDBC':
			case 'IDeskBarClient::UIActivateDBC':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'IDeskBarClient::GetSize':
				returnStdcall(cpu, S_OK, 3);
				return true;
			case 'IOleCommandTarget::QueryStatus':
				returnStdcall(cpu, E_FAIL, 5);
				return true;
			case 'IOleCommandTarget::Exec':
				returnStdcall(cpu, S_OK, 6);
				return true;
			case 'IServiceProvider::QueryService': {
				const ppv = readArg(cpu, 3);
				if (ppv !== 0) mem.writeU32(ppv, 0);
				returnStdcall(cpu, 0x8000_4002, 4);
				return true;
			}

			case 'IDxDiagProvider::QueryInterface': {
				const self = readArg(cpu, 0);
				const riid = readArg(cpu, 1);
				const ppv = readArg(cpu, 2);
				const d1 = riid !== 0 ? (mem.readU32(riid) >>> 0) : 0;
				if (d1 === 0x7d0f_462f && this.imports) {
					// Undocumented XP IDxDiagProviderPrivate ({7D0F462F-4064-4862-BC7F-933E5058C10E})
					// vtable[3] = ExecMethod(LPCWSTR pwszMethodName, VARIANT* pvarParam) (3 stdcall args)
					const vtable = this.getOrCreateComVtable(mem, 'IDxDiagProviderPrivate', [
						'QueryInterface',
						'AddRef',
						'Release',
						'ExecMethod',
					]);
					const privObj = mem.heapAlloc(16, true);
					mem.writeU32(privObj, vtable);
					mem.writeU32(privObj + 4, 1);
					if (ppv !== 0) mem.writeU32(ppv, privObj);
					returnStdcall(cpu, S_OK, 3);
					return true;
				}
				if (ppv !== 0) mem.writeU32(ppv, self);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}

			case 'IDxDiagProviderPrivate::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, self);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}

			case 'IDxDiagProviderPrivate::AddRef': {
				const self = readArg(cpu, 0);
				const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}

			case 'IDxDiagProviderPrivate::Release': {
				const self = readArg(cpu, 0);
				const cur = self !== 0 ? mem.readU32(self + 4) : 1;
				const next = cur > 0 ? cur - 1 : 0;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}

			case 'IDxDiagProviderPrivate::ExecMethod': {
				returnStdcall(cpu, S_OK, 3);
				return true;
			}

			case 'IPicture::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, self);
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'IPicture::AddRef': {
				returnStdcall(cpu, 2, 1);
				return true;
			}
			case 'IPicture::Release': {
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'IPicture::get_Handle':
			case 'IPicture::get_hPal':
			case 'IPicture::get_CurDC':
			case 'IPicture::get_KeepOriginalFormat':
			case 'IPicture::get_Attributes': {
				const pOut = readArg(cpu, 1);
				if (pOut !== 0) mem.writeU32(pOut, 0);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'IPicture::get_Type': {
				const pOut = readArg(cpu, 1);
				if (pOut !== 0) mem.writeU16(pOut, 1); // PICTYPE_BITMAP
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'IPicture::get_Width':
			case 'IPicture::get_Height': {
				const pOut = readArg(cpu, 1);
				if (pOut !== 0) mem.writeU32(pOut, 2540); // 1 inch in HIMETRIC
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'IPicture::Render': {
				// (this, hDC, x, y, cx, cy, xSrc, ySrc, cxSrc, cySrc, pRcWBounds) = 11 args
				returnStdcall(cpu, 0, 11);
				return true;
			}
			case 'IPicture::set_hPal':
			case 'IPicture::put_KeepOriginalFormat': {
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'IPicture::PictureChanged': {
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'IPicture::SelectPicture': {
				const phDCOut = readArg(cpu, 2);
				const phBmpOut = readArg(cpu, 3);
				if (phDCOut !== 0) mem.writeU32(phDCOut, 0);
				if (phBmpOut !== 0) mem.writeU32(phBmpOut, 0);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'IPicture::SaveAsFile': {
				const pCbSize = readArg(cpu, 3);
				if (pCbSize !== 0) mem.writeU32(pCbSize, 0);
				returnStdcall(cpu, 0, 4);
				return true;
			}

			case 'IDxDiagContainer::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, self);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}

			case 'IDxDiagProvider::AddRef':
			case 'IDxDiagContainer::AddRef': {
				const self = readArg(cpu, 0);
				const next = self !== 0 ? ((mem.readU32(self + 4) + 1) >>> 0) : 1;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}

			case 'IDxDiagProvider::Release':
			case 'IDxDiagContainer::Release': {
				const self = readArg(cpu, 0);
				const cur = self !== 0 ? mem.readU32(self + 4) : 1;
				const next = cur > 0 ? cur - 1 : 0;
				if (self !== 0) mem.writeU32(self + 4, next);
				returnStdcall(cpu, next, 1);
				return true;
			}

			case 'IDxDiagProvider::Initialize': {
				this.dxDiagRoot = buildDxDiagTree();
				returnStdcall(cpu, S_OK, 2);
				return true;
			}

			case 'IDxDiagProvider::GetRootContainer': {
				const ppInstance = readArg(cpu, 1);
				if (!this.dxDiagRoot) this.dxDiagRoot = buildDxDiagTree();
				const containerObj = this.allocDxDiagContainer(mem, this.dxDiagRoot);
				if (ppInstance !== 0) mem.writeU32(ppInstance, containerObj);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}

			case 'IDxDiagContainer::GetNumberOfChildContainers': {
				const self = readArg(cpu, 0);
				const pdwCount = readArg(cpu, 1);
				const node = this.dxDiagContainers.get(self);
				if (pdwCount !== 0) mem.writeU32(pdwCount, node ? node.children.length : 0);
				returnStdcall(cpu, node ? S_OK : E_INVALIDARG, 2);
				return true;
			}

			case 'IDxDiagContainer::EnumChildContainerNames': {
				const self = readArg(cpu, 0);
				const dwIndex = readArg(cpu, 1) >>> 0;
				const pwszContainer = readArg(cpu, 2);
				const cchContainer = readArg(cpu, 3) >>> 0;
				const node = this.dxDiagContainers.get(self);
				if (!node || dwIndex >= node.children.length) {
					returnStdcall(cpu, E_INVALIDARG, 4);
					return true;
				}
				const name = node.children[dwIndex].name;
				if (pwszContainer !== 0 && cchContainer > 0) {
					mem.writeWString(pwszContainer, name.slice(0, cchContainer - 1));
				}
				returnStdcall(cpu, S_OK, 4);
				return true;
			}

			case 'IDxDiagContainer::GetChildContainer': {
				const self = readArg(cpu, 0);
				const pwszContainer = readArg(cpu, 1);
				const ppInstance = readArg(cpu, 2);
				const startNode = this.dxDiagContainers.get(self);
				if (!startNode || pwszContainer === 0) {
					if (ppInstance !== 0) mem.writeU32(ppInstance, 0);
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				let node: DxDiagNode = startNode;
				const path = mem.readWString(pwszContainer);
				const parts = path.split('.').filter(Boolean);
				for (const part of parts) {
					const lower = part.toLowerCase();
					const next: DxDiagNode | undefined = node.children.find((c) => c.name.toLowerCase() === lower);
					if (!next) {
						if (ppInstance !== 0) mem.writeU32(ppInstance, 0);
						returnStdcall(cpu, E_INVALIDARG, 3);
						return true;
					}
					node = next;
				}
				const childObj = this.allocDxDiagContainer(mem, node);
				if (ppInstance !== 0) mem.writeU32(ppInstance, childObj);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}

			case 'IDxDiagContainer::GetNumberOfProps': {
				const self = readArg(cpu, 0);
				const pdwCount = readArg(cpu, 1);
				const node = this.dxDiagContainers.get(self);
				if (pdwCount !== 0) mem.writeU32(pdwCount, node ? node.props.size : 0);
				returnStdcall(cpu, node ? S_OK : E_INVALIDARG, 2);
				return true;
			}

			case 'IDxDiagContainer::EnumPropNames': {
				const self = readArg(cpu, 0);
				const dwIndex = readArg(cpu, 1) >>> 0;
				const pwszPropName = readArg(cpu, 2);
				const cchPropName = readArg(cpu, 3) >>> 0;
				const node = this.dxDiagContainers.get(self);
				if (!node) {
					returnStdcall(cpu, E_INVALIDARG, 4);
					return true;
				}
				const keys = [...node.props.keys()];
				if (dwIndex >= keys.length) {
					returnStdcall(cpu, E_INVALIDARG, 4);
					return true;
				}
				if (pwszPropName !== 0 && cchPropName > 0) {
					mem.writeWString(pwszPropName, keys[dwIndex].slice(0, cchPropName - 1));
				}
				returnStdcall(cpu, S_OK, 4);
				return true;
			}

			case 'IDxDiagContainer::GetProp': {
				const self = readArg(cpu, 0);
				const pwszPropName = readArg(cpu, 1);
				const pvarProp = readArg(cpu, 2);
				const node = this.dxDiagContainers.get(self);
				if (!node || pwszPropName === 0 || pvarProp === 0) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const propName = mem.readWString(pwszPropName);
				let val = node.props.get(propName);
				if (val === undefined) {
					const lower = propName.toLowerCase();
					for (const [k, v] of node.props.entries()) {
						if (k.toLowerCase() === lower) {
							val = v;
							break;
						}
					}
				}
				if (val === undefined) {
					if (propName.startsWith('b')) {
						val = false;
					} else if (propName.startsWith('ull')) {
						val = '0';
					} else if (
						propName.startsWith('dw') ||
						propName.startsWith('l') ||
						propName.startsWith('n') ||
						propName.startsWith('i')
					) {
						val = 0;
					} else {
						val = '';
					}
				}
				// Clear 16-byte VARIANT struct
				mem.writeU32(pvarProp + 0, 0);
				mem.writeU32(pvarProp + 4, 0);
				mem.writeU32(pvarProp + 8, 0);
				mem.writeU32(pvarProp + 12, 0);
				if (typeof val === 'string') {
					mem.writeU16(pvarProp + 0, 8); // VT_BSTR
					mem.writeU32(pvarProp + 8, this.allocBstrFromString(mem, val));
				} else if (typeof val === 'boolean') {
					mem.writeU16(pvarProp + 0, 11); // VT_BOOL
					mem.writeU16(pvarProp + 8, val ? 0xffff : 0x0000);
				} else if (propName.startsWith('l') || propName.startsWith('n')) {
					mem.writeU16(pvarProp + 0, 3); // VT_I4 (signed LONG / INT)
					mem.writeU32(pvarProp + 8, val | 0);
				} else {
					mem.writeU16(pvarProp + 0, 19); // VT_UI4 (unsigned DWORD)
					mem.writeU32(pvarProp + 8, val >>> 0);
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}

			case 'CoGetClassObject': {
				const ppv = readArg(cpu, 4);
				const rclsid = readArg(cpu, 0);
				if (this.inprocActivator && rclsid !== 0 && (readArg(cpu, 1) & 0x1) !== 0) { // CLSCTX_INPROC_SERVER
					returnStdcall(cpu, await this.inprocActivator.getClassObject(rclsid, readArg(cpu, 3), ppv), 5);
					return true;
				}
				if (ppv !== 0) mem.writeU32(ppv, 0);
				returnStdcall(cpu, CLASS_E_CLASSNOTAVAILABLE, 5);
				return true;
			}

			case 'CoTaskMemAlloc': {
				const cb = readArg(cpu, 0);
				returnStdcall(cpu, mem.heapAlloc(cb, false), 1);
				return true;
			}

			case 'CoTaskMemRealloc': {
				const pv = readArg(cpu, 0);
				const cb = readArg(cpu, 1);
				if (cb === 0) {
					if (pv !== 0) mem.heapFree(pv);
					returnStdcall(cpu, 0, 2);
					return true;
				}
				const next = mem.heapAlloc(cb, false);
				if (next !== 0 && pv !== 0) {
					const oldSz = mem.heapSize(pv);
					const copyLen = Math.min(oldSz, cb);
					if (copyLen > 0) mem.writeBytes(next, mem.readBytes(pv, copyLen));
					mem.heapFree(pv);
				}
				returnStdcall(cpu, next, 2);
				return true;
			}

			case 'CoTaskMemFree': {
				const pv = readArg(cpu, 0);
				if (pv !== 0) mem.heapFree(pv);
				returnStdcall(cpu, 0, 1);
				return true;
			}

			case 'CoCreateGuid': {
				const pGuid = readArg(cpu, 0);
				if (pGuid === 0) {
					returnStdcall(cpu, E_INVALIDARG, 1);
					return true;
				}
				const raw = new Uint8Array(16);
				fillCryptoRandom(raw);
				// RFC 4122 v4 in Windows GUID binary layout (Data3 high byte at offset 7, Data4[0] at offset 8)
				raw[7] = (raw[7] & 0x0f) | 0x40;
				raw[8] = (raw[8] & 0x3f) | 0x80;
				mem.writeBytes(pGuid, raw);
				returnStdcall(cpu, S_OK, 1);
				return true;
			}

			case 'StringFromGUID2': {
				const pGuid = readArg(cpu, 0);
				const lpsz = readArg(cpu, 1);
				const cchMax = readArg(cpu, 2);
				if (pGuid === 0 || lpsz === 0 || cchMax < 39) {
					returnStdcall(cpu, 0, 3);
					return true;
				}
				const d1 = mem.readU32(pGuid + 0).toString(16).padStart(8, '0').toUpperCase();
				const d2 = mem.readU16(pGuid + 4).toString(16).padStart(4, '0').toUpperCase();
				const d3 = mem.readU16(pGuid + 6).toString(16).padStart(4, '0').toUpperCase();
				const d4 = mem.readBytes(pGuid + 8, 8);
				const hex = (b: number) => b.toString(16).padStart(2, '0').toUpperCase();
				const text = `{${d1}-${d2}-${d3}-${hex(d4[0])}${hex(d4[1])}-${hex(d4[2])}${hex(d4[3])}${hex(d4[4])}${hex(d4[5])}${hex(d4[6])}${hex(d4[7])}}`;
				mem.writeWString(lpsz, text, cchMax);
				returnStdcall(cpu, 39, 3);
				return true;
			}

			case 'StgCreateDocfile': {
				// HRESULT StgCreateDocfile(const WCHAR *pwcsName, DWORD grfMode, DWORD reserved, IStorage **ppstgOpen)
				const pwcsName = readArg(cpu, 0) >>> 0;
				const ppstgOpen = readArg(cpu, 3) >>> 0;
				if (ppstgOpen === 0) {
					returnStdcall(cpu, 0x8003_0009, 4); // STG_E_INVALIDPOINTER
					return true;
				}
				const name = pwcsName !== 0 ? mem.readWString(pwcsName) : '';
				const obj = this.allocOleStorage(mem, name);
				if (obj === 0) {
					mem.writeU32(ppstgOpen, 0);
					returnStdcall(cpu, E_OUTOFMEMORY, 4);
					return true;
				}
				mem.writeU32(ppstgOpen, obj);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}

			case 'CreateClassMoniker': {
				// HRESULT CreateClassMoniker(REFCLSID rclsid, LPMONIKER *ppmk)
				const rclsid = readArg(cpu, 0) >>> 0;
				const ppmk = readArg(cpu, 1) >>> 0;
				if (rclsid === 0 || ppmk === 0) {
					if (ppmk !== 0) mem.writeU32(ppmk, 0);
					returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				const clsidBytes = new Uint8Array(mem.readBytes(rclsid, 16));
				const obj = this.allocClassMoniker(mem, clsidBytes);
				if (obj === 0) {
					mem.writeU32(ppmk, 0);
					returnStdcall(cpu, E_OUTOFMEMORY, 2);
					return true;
				}
				mem.writeU32(ppmk, obj);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}

			case 'IStorage::QueryInterface': {
				const self = readArg(cpu, 0) >>> 0;
				const ppv = readArg(cpu, 2) >>> 0;
				if (ppv === 0) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const ref = (mem.readU32(self + 4) + 1) >>> 0;
				mem.writeU32(self + 4, ref);
				mem.writeU32(ppv, self);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IStorage::AddRef': {
				const self = readArg(cpu, 0) >>> 0;
				const ref = (mem.readU32(self + 4) + 1) >>> 0;
				mem.writeU32(self + 4, ref);
				returnStdcall(cpu, ref, 1);
				return true;
			}
			case 'IStorage::Release': {
				const self = readArg(cpu, 0) >>> 0;
				const cur = mem.readU32(self + 4);
				const next = cur > 0 ? cur - 1 : 0;
				mem.writeU32(self + 4, next);
				if (next === 0) {
					this.oleStorages.delete(self);
					mem.heapFree(self);
				}
				returnStdcall(cpu, next, 1);
				return true;
			}
			case 'IStorage::CreateStream': {
				const self = readArg(cpu, 0) >>> 0;
				const pwcsName = readArg(cpu, 1) >>> 0;
				const ppstm = readArg(cpu, 5) >>> 0;
				if (ppstm === 0) {
					returnStdcall(cpu, 0x8003_0009, 6);
					return true;
				}
				const name = pwcsName !== 0 ? mem.readWString(pwcsName) : '';
				const stm = this.allocOleStream(mem, name);
				const stg = this.oleStorages.get(self);
				if (stg && stm !== 0) stg.streams.set(name.toLowerCase(), stm);
				mem.writeU32(ppstm, stm);
				returnStdcall(cpu, stm !== 0 ? S_OK : E_OUTOFMEMORY, 6);
				return true;
			}
			case 'IStorage::OpenStream': {
				const self = readArg(cpu, 0) >>> 0;
				const pwcsName = readArg(cpu, 1) >>> 0;
				const ppstm = readArg(cpu, 5) >>> 0;
				if (ppstm === 0) {
					returnStdcall(cpu, 0x8003_0009, 6);
					return true;
				}
				const name = pwcsName !== 0 ? mem.readWString(pwcsName) : '';
				const stg = this.oleStorages.get(self);
				const existing = stg?.streams.get(name.toLowerCase()) ?? 0;
				if (existing === 0) {
					mem.writeU32(ppstm, 0);
					returnStdcall(cpu, 0x8003_0002, 6); // STG_E_FILENOTFOUND
					return true;
				}
				const ref = (mem.readU32(existing + 4) + 1) >>> 0;
				mem.writeU32(existing + 4, ref);
				mem.writeU32(ppstm, existing);
				returnStdcall(cpu, S_OK, 6);
				return true;
			}
			case 'IStorage::CreateStorage': {
				const self = readArg(cpu, 0) >>> 0;
				const pwcsName = readArg(cpu, 1) >>> 0;
				const ppstg = readArg(cpu, 5) >>> 0;
				if (ppstg === 0) {
					returnStdcall(cpu, 0x8003_0009, 6);
					return true;
				}
				const name = pwcsName !== 0 ? mem.readWString(pwcsName) : '';
				const child = this.allocOleStorage(mem, name);
				const stg = this.oleStorages.get(self);
				if (stg && child !== 0) stg.storages.set(name.toLowerCase(), child);
				mem.writeU32(ppstg, child);
				returnStdcall(cpu, child !== 0 ? S_OK : E_OUTOFMEMORY, 6);
				return true;
			}
			case 'IStorage::OpenStorage': {
				const self = readArg(cpu, 0) >>> 0;
				const pwcsName = readArg(cpu, 1) >>> 0;
				const ppstg = readArg(cpu, 6) >>> 0;
				if (ppstg === 0) {
					returnStdcall(cpu, 0x8003_0009, 7);
					return true;
				}
				const name = pwcsName !== 0 ? mem.readWString(pwcsName) : '';
				const stg = this.oleStorages.get(self);
				const existing = stg?.storages.get(name.toLowerCase()) ?? 0;
				if (existing === 0) {
					mem.writeU32(ppstg, 0);
					returnStdcall(cpu, 0x8003_0002, 7); // STG_E_FILENOTFOUND
					return true;
				}
				const ref = (mem.readU32(existing + 4) + 1) >>> 0;
				mem.writeU32(existing + 4, ref);
				mem.writeU32(ppstg, existing);
				returnStdcall(cpu, S_OK, 7);
				return true;
			}
			case 'IStorage::CopyTo':
			case 'IStorage::MoveElementTo':
			case 'IStorage::SetElementTimes':
				returnStdcall(cpu, S_OK, 5);
				return true;
			case 'IStorage::Commit':
			case 'IStorage::DestroyElement':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'IStorage::Revert':
				returnStdcall(cpu, S_OK, 1);
				return true;
			case 'IStorage::EnumElements': {
				const ppenum = readArg(cpu, 4) >>> 0;
				if (ppenum !== 0) mem.writeU32(ppenum, 0);
				returnStdcall(cpu, 0x8000_4001, 5); // E_NOTIMPL
				return true;
			}
			case 'IStorage::RenameElement':
			case 'IStorage::SetStateBits':
				returnStdcall(cpu, S_OK, 3);
				return true;
			case 'IStorage::SetClass': {
				const self = readArg(cpu, 0) >>> 0;
				const pClsid = readArg(cpu, 1) >>> 0;
				const stg = this.oleStorages.get(self);
				if (stg && pClsid !== 0) stg.clsid.set(mem.readBytes(pClsid, 16));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IStorage::Stat': {
				const self = readArg(cpu, 0) >>> 0;
				const pStat = readArg(cpu, 1) >>> 0;
				const grfStatFlag = readArg(cpu, 2) >>> 0;
				const stg = this.oleStorages.get(self);
				if (pStat !== 0) {
					mem.zero(pStat, 72);
					if ((grfStatFlag & 1) === 0 && stg && stg.name.length > 0) {
						const namePtr = mem.heapAlloc((stg.name.length + 1) * 2, true);
						if (namePtr !== 0) {
							mem.writeWString(namePtr, stg.name);
							mem.writeU32(pStat + 0, namePtr);
						}
					}
					mem.writeU32(pStat + 4, 1); // STGTY_STORAGE
					if (stg) mem.writeBytes(pStat + 48, stg.clsid);
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}

			case 'IStream::QueryInterface': {
				const self = readArg(cpu, 0) >>> 0;
				const ppv = readArg(cpu, 2) >>> 0;
				if (ppv === 0) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const ref = (mem.readU32(self + 4) + 1) >>> 0;
				mem.writeU32(self + 4, ref);
				mem.writeU32(ppv, self);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IStream::AddRef': {
				const self = readArg(cpu, 0) >>> 0;
				const ref = (mem.readU32(self + 4) + 1) >>> 0;
				mem.writeU32(self + 4, ref);
				returnStdcall(cpu, ref, 1);
				return true;
			}
			case 'IStream::Release': {
				const self = readArg(cpu, 0) >>> 0;
				const cur = mem.readU32(self + 4);
				const next = cur > 0 ? cur - 1 : 0;
				mem.writeU32(self + 4, next);
				if (next === 0) {
					this.oleStreams.delete(self);
					mem.heapFree(self);
				}
				returnStdcall(cpu, next, 1);
				return true;
			}
			case 'IStream::Read': {
				const self = readArg(cpu, 0) >>> 0;
				const pv = readArg(cpu, 1) >>> 0;
				const cb = readArg(cpu, 2) >>> 0;
				const pcbRead = readArg(cpu, 3) >>> 0;
				const stm = this.oleStreams.get(self);
				if (!stm || pv === 0) {
					if (pcbRead !== 0) mem.writeU32(pcbRead, 0);
					returnStdcall(cpu, S_FALSE, 4);
					return true;
				}
				const avail = Math.max(0, stm.data.length - stm.pos);
				const n = Math.min(cb, avail);
				if (n > 0) {
					mem.writeBytes(pv, stm.data.subarray(stm.pos, stm.pos + n));
					stm.pos += n;
				}
				if (pcbRead !== 0) mem.writeU32(pcbRead, n >>> 0);
				returnStdcall(cpu, n === cb ? S_OK : S_FALSE, 4);
				return true;
			}
			case 'IStream::Write': {
				const self = readArg(cpu, 0) >>> 0;
				const pv = readArg(cpu, 1) >>> 0;
				const cb = readArg(cpu, 2) >>> 0;
				const pcbWritten = readArg(cpu, 3) >>> 0;
				const stm = this.oleStreams.get(self);
				if (!stm || (cb > 0 && pv === 0)) {
					if (pcbWritten !== 0) mem.writeU32(pcbWritten, 0);
					returnStdcall(cpu, 0x8003_0009, 4);
					return true;
				}
				const end = stm.pos + cb;
				if (end > stm.data.length) {
					const grown = new Uint8Array(end);
					grown.set(stm.data);
					stm.data = grown;
				}
				if (cb > 0) {
					stm.data.set(mem.readBytes(pv, cb), stm.pos);
					stm.pos = end;
				}
				if (pcbWritten !== 0) mem.writeU32(pcbWritten, cb >>> 0);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'IStream::Seek': {
				// HRESULT Seek(this, LARGE_INTEGER dlibMove (2 u32s), DWORD dwOrigin, ULARGE_INTEGER *plibNewPosition) -> 5 args
				const self = readArg(cpu, 0) >>> 0;
				const moveLo = readArg(cpu, 1) | 0;
				const dwOrigin = readArg(cpu, 3) >>> 0;
				const plibNew = readArg(cpu, 4) >>> 0;
				const stm = this.oleStreams.get(self);
				if (stm) {
					const base = dwOrigin === 0 ? 0 : dwOrigin === 1 ? stm.pos : stm.data.length;
					stm.pos = Math.max(0, base + moveLo);
					if (plibNew !== 0) {
						mem.writeU32(plibNew + 0, stm.pos >>> 0);
						mem.writeU32(plibNew + 4, 0);
					}
				}
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'IStream::SetSize': {
				// HRESULT SetSize(this, ULARGE_INTEGER libNewSize (2 u32s)) -> 3 args
				const self = readArg(cpu, 0) >>> 0;
				const newSize = readArg(cpu, 1) >>> 0;
				const stm = this.oleStreams.get(self);
				if (stm) {
					const next = new Uint8Array(newSize);
					next.set(stm.data.subarray(0, Math.min(stm.data.length, newSize)));
					stm.data = next;
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IStream::CopyTo': {
				// HRESULT CopyTo(this, IStream *pstm, ULARGE_INTEGER cb (2 u32s), ULARGE_INTEGER *pcbRead, ULARGE_INTEGER *pcbWritten) -> 6 args
				const pcbRead = readArg(cpu, 4) >>> 0;
				const pcbWritten = readArg(cpu, 5) >>> 0;
				if (pcbRead !== 0) mem.zero(pcbRead, 8);
				if (pcbWritten !== 0) mem.zero(pcbWritten, 8);
				returnStdcall(cpu, S_OK, 6);
				return true;
			}
			case 'IStream::Commit':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'IStream::Revert':
				returnStdcall(cpu, S_OK, 1);
				return true;
			case 'IStream::LockRegion':
			case 'IStream::UnlockRegion':
				// (this, ULARGE_INTEGER offset (2), ULARGE_INTEGER cb (2), DWORD lockType) -> 6 args
				returnStdcall(cpu, S_OK, 6);
				return true;
			case 'IStream::Stat': {
				const self = readArg(cpu, 0) >>> 0;
				const pStat = readArg(cpu, 1) >>> 0;
				const grfStatFlag = readArg(cpu, 2) >>> 0;
				const stm = this.oleStreams.get(self);
				if (pStat !== 0) {
					mem.zero(pStat, 72);
					if ((grfStatFlag & 1) === 0 && stm && stm.name.length > 0) {
						const namePtr = mem.heapAlloc((stm.name.length + 1) * 2, true);
						if (namePtr !== 0) {
							mem.writeWString(namePtr, stm.name);
							mem.writeU32(pStat + 0, namePtr);
						}
					}
					mem.writeU32(pStat + 4, 2); // STGTY_STREAM
					mem.writeU32(pStat + 8, stm ? stm.data.length >>> 0 : 0);
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IStream::Clone': {
				const self = readArg(cpu, 0) >>> 0;
				const ppstm = readArg(cpu, 1) >>> 0;
				const stm = this.oleStreams.get(self);
				if (ppstm === 0) {
					returnStdcall(cpu, 0x8003_0009, 2);
					return true;
				}
				const clone = this.allocOleStream(mem, stm?.name ?? '');
				const cloneRec = this.oleStreams.get(clone);
				if (stm && cloneRec) {
					cloneRec.data = new Uint8Array(stm.data);
					cloneRec.pos = stm.pos;
				}
				mem.writeU32(ppstm, clone);
				returnStdcall(cpu, clone !== 0 ? S_OK : E_OUTOFMEMORY, 2);
				return true;
			}

			case 'IMoniker::QueryInterface': {
				const self = readArg(cpu, 0) >>> 0;
				const ppv = readArg(cpu, 2) >>> 0;
				if (ppv === 0) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const ref = (mem.readU32(self + 4) + 1) >>> 0;
				mem.writeU32(self + 4, ref);
				mem.writeU32(ppv, self);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IMoniker::AddRef': {
				const self = readArg(cpu, 0) >>> 0;
				const ref = (mem.readU32(self + 4) + 1) >>> 0;
				mem.writeU32(self + 4, ref);
				returnStdcall(cpu, ref, 1);
				return true;
			}
			case 'IMoniker::Release': {
				const self = readArg(cpu, 0) >>> 0;
				const cur = mem.readU32(self + 4);
				const next = cur > 0 ? cur - 1 : 0;
				mem.writeU32(self + 4, next);
				if (next === 0) {
					this.oleMonikers.delete(self);
					mem.heapFree(self);
				}
				returnStdcall(cpu, next, 1);
				return true;
			}
			case 'IMoniker::GetClassID': {
				const pClassId = readArg(cpu, 1) >>> 0;
				if (pClassId !== 0) {
					// CLSID_ClassMoniker {0000031A-0000-0000-C000-000000000046}
					mem.writeBytes(
						pClassId,
						new Uint8Array([0x1a, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46]),
					);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IMoniker::IsDirty':
				returnStdcall(cpu, S_FALSE, 1);
				return true;
			case 'IMoniker::Load':
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'IMoniker::Save':
				returnStdcall(cpu, S_OK, 3);
				return true;
			case 'IMoniker::GetSizeMax': {
				const pcb = readArg(cpu, 1) >>> 0;
				if (pcb !== 0) {
					mem.writeU32(pcb + 0, 16);
					mem.writeU32(pcb + 4, 0);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IMoniker::BindToObject':
			case 'IMoniker::BindToStorage': {
				const ppv = readArg(cpu, 4) >>> 0;
				if (ppv !== 0) mem.writeU32(ppv, 0);
				returnStdcall(cpu, REGDB_E_CLASSNOTREG, 5);
				return true;
			}
			case 'IMoniker::Reduce': {
				const self = readArg(cpu, 0) >>> 0;
				const ppmkReduced = readArg(cpu, 4) >>> 0;
				if (ppmkReduced !== 0) {
					const ref = (mem.readU32(self + 4) + 1) >>> 0;
					mem.writeU32(self + 4, ref);
					mem.writeU32(ppmkReduced, self);
				}
				returnStdcall(cpu, 0x0004_01e2, 5); // MK_S_REDUCED_TO_SELF
				return true;
			}
			case 'IMoniker::ComposeWith': {
				const ppmkComp = readArg(cpu, 3) >>> 0;
				if (ppmkComp !== 0) mem.writeU32(ppmkComp, 0);
				returnStdcall(cpu, 0x8000_4001, 4); // E_NOTIMPL
				return true;
			}
			case 'IMoniker::Enum': {
				const ppenum = readArg(cpu, 2) >>> 0;
				if (ppenum !== 0) mem.writeU32(ppenum, 0);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IMoniker::IsEqual': {
				const self = readArg(cpu, 0) >>> 0;
				const other = readArg(cpu, 1) >>> 0;
				const a = this.oleMonikers.get(self);
				const b = this.oleMonikers.get(other);
				if (a && b) {
					let eq = true;
					for (let i = 0; i < 16; i++) {
						if (a.clsid[i] !== b.clsid[i]) {
							eq = false;
							break;
						}
					}
					returnStdcall(cpu, eq ? S_OK : S_FALSE, 2);
					return true;
				}
				returnStdcall(cpu, S_FALSE, 2);
				return true;
			}
			case 'IMoniker::Hash': {
				const self = readArg(cpu, 0) >>> 0;
				const pdwHash = readArg(cpu, 1) >>> 0;
				const mk = this.oleMonikers.get(self);
				if (pdwHash !== 0) {
					let h = 0;
					if (mk) {
						for (let i = 0; i < 16; i++) h = ((h * 31) + mk.clsid[i]) >>> 0;
					}
					mem.writeU32(pdwHash, h);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IMoniker::IsRunning':
				returnStdcall(cpu, S_FALSE, 4);
				return true;
			case 'IMoniker::GetTimeOfLastChange':
				returnStdcall(cpu, 0x8004_01ea, 4); // MK_E_UNAVAILABLE
				return true;
			case 'IMoniker::Inverse': {
				const ppmk = readArg(cpu, 1) >>> 0;
				if (ppmk !== 0) mem.writeU32(ppmk, 0);
				returnStdcall(cpu, 0x8004_01ec, 2); // MK_E_NOINVERSE
				return true;
			}
			case 'IMoniker::CommonPrefixWith':
			case 'IMoniker::RelativePathTo': {
				const ppmkOut = readArg(cpu, 2) >>> 0;
				if (ppmkOut !== 0) mem.writeU32(ppmkOut, 0);
				returnStdcall(cpu, 0x8004_01ee, 3); // MK_E_NOPREFIX
				return true;
			}
			case 'IMoniker::GetDisplayName': {
				const self = readArg(cpu, 0) >>> 0;
				const ppszName = readArg(cpu, 3) >>> 0;
				const mk = this.oleMonikers.get(self);
				if (ppszName === 0) {
					returnStdcall(cpu, E_INVALIDARG, 4);
					return true;
				}
				let text = 'clsid:00000000-0000-0000-0000-000000000000:';
				if (mk) {
					const dv = new DataView(mk.clsid.buffer, mk.clsid.byteOffset, 16);
					const d1 = dv.getUint32(0, true).toString(16).padStart(8, '0').toUpperCase();
					const d2 = dv.getUint16(4, true).toString(16).padStart(4, '0').toUpperCase();
					const d3 = dv.getUint16(6, true).toString(16).padStart(4, '0').toUpperCase();
					const hex = (b: number) => b.toString(16).padStart(2, '0').toUpperCase();
					const c = mk.clsid;
					text = `clsid:${d1}-${d2}-${d3}-${hex(c[8])}${hex(c[9])}-${hex(c[10])}${hex(c[11])}${hex(c[12])}${hex(c[13])}${hex(c[14])}${hex(c[15])}:`;
				}
				const buf = mem.heapAlloc((text.length + 1) * 2, true);
				if (buf !== 0) mem.writeWString(buf, text);
				mem.writeU32(ppszName, buf);
				returnStdcall(cpu, buf !== 0 ? S_OK : E_OUTOFMEMORY, 4);
				return true;
			}
			case 'IMoniker::ParseDisplayName': {
				const pchEaten = readArg(cpu, 4) >>> 0;
				const ppmkOut = readArg(cpu, 5) >>> 0;
				if (pchEaten !== 0) mem.writeU32(pchEaten, 0);
				if (ppmkOut !== 0) mem.writeU32(ppmkOut, 0);
				returnStdcall(cpu, 0x8004_01e4, 6); // MK_E_SYNTAX
				return true;
			}
			case 'IMoniker::IsSystemMoniker': {
				const pdwMksys = readArg(cpu, 1) >>> 0;
				if (pdwMksys !== 0) mem.writeU32(pdwMksys, 7); // MKSYS_CLASSMONIKER
				returnStdcall(cpu, S_OK, 2);
				return true;
			}

			default:
				return false;
		}
	}

	// =========================================================================
	// 2b. oleaut32.dll
	// =========================================================================
	private allocBstrLen(mem: GuestMemory, strPtr: number, charCount: number): number {
		const byteLen = (charCount >>> 0) * 2;
		const base = mem.heapAlloc(4 + byteLen + 2, true);
		if (base === 0) return 0;
		mem.writeU32(base, byteLen);
		if (strPtr !== 0 && byteLen > 0) {
			mem.writeBytes(base + 4, mem.readBytes(strPtr, byteLen));
		}
		mem.writeU16(base + 4 + byteLen, 0);
		return (base + 4) >>> 0;
	}

	private freeBstr(mem: GuestMemory, bstr: number): void {
		if (bstr !== 0 && bstr >= 4) {
			mem.heapFree((bstr - 4) >>> 0);
		}
	}

	private dispatchOleaut32(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const resolved =
			fn === 'Ordinal#2' ? 'SysAllocString' :
			fn === 'Ordinal#4' ? 'SysAllocStringLen' :
			fn === 'Ordinal#6' ? 'SysFreeString' :
			fn === 'Ordinal#7' ? 'SysStringLen' :
			fn === 'Ordinal#8' ? 'VariantInit' :
			fn === 'Ordinal#9' ? 'VariantClear' :
			fn === 'Ordinal#10' ? 'VariantCopy' :
			fn === 'Ordinal#12' ? 'VariantChangeType' :
			fn === 'Ordinal#149' ? 'SysStringByteLen' :
			fn === 'Ordinal#150' ? 'SysAllocStringByteLen' :
			fn === 'Ordinal#161' ? 'LoadTypeLib' :
			fn === 'Ordinal#162' ? 'LoadRegTypeLib' :
			fn === 'Ordinal#248' ? 'OleCreatePropertyFrame' :
			fn === 'Ordinal#249' ? 'OleCreateFontIndirect' :
			fn === 'Ordinal#250' ? 'OleCreatePictureIndirect' :
			fn === 'Ordinal#251' ? 'OleLoadPicture' :
			fn === 'Ordinal#252' ? 'OleIconToCursor' :
			fn === 'Ordinal#253' ? 'OleCreatePropertyFrameIndirect' :
			fn === 'Ordinal#254' ? 'OleTranslateColor' :
			fn;
		switch (resolved) {
			case 'LoadTypeLib': {
				const pptlib = readArg(cpu, 1);
				if (pptlib !== 0) mem.writeU32(pptlib, 0);
				returnStdcall(cpu, 0x8002_801d, 2); // TYPE_E_CANTLOADLIBRARY
				return true;
			}
			case 'LoadRegTypeLib': {
				const pptlib = readArg(cpu, 4);
				if (pptlib !== 0) mem.writeU32(pptlib, 0);
				returnStdcall(cpu, 0x8002_801d, 5); // TYPE_E_CANTLOADLIBRARY
				return true;
			}
			case 'OleTranslateColor': {
				const clr = readArg(cpu, 0) >>> 0;
				const pColorRef = readArg(cpu, 2);
				if (pColorRef !== 0) mem.writeU32(pColorRef, clr & 0x00ff_ffff);
				returnStdcall(cpu, 0, 3); // S_OK
				return true;
			}
			case 'OleCreateFontIndirect': {
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, 0);
				returnStdcall(cpu, 0x8000_4002, 3); // E_NOINTERFACE
				return true;
			}
			case 'OleCreatePictureIndirect': {
				const ppv = readArg(cpu, 3);
				if (ppv !== 0) {
					const vtable = this.getOrCreateComVtable(mem, 'IPicture', [
						'QueryInterface',
						'AddRef',
						'Release',
						'get_Handle',
						'get_hPal',
						'get_Type',
						'get_Width',
						'get_Height',
						'Render',
						'set_hPal',
						'get_CurDC',
						'SelectPicture',
						'get_KeepOriginalFormat',
						'put_KeepOriginalFormat',
						'PictureChanged',
						'SaveAsFile',
						'get_Attributes',
					]);
					if (vtable !== 0) {
						const obj = mem.heapAlloc(8, true);
						mem.writeU32(obj, vtable);
						mem.writeU32(ppv, obj);
						returnStdcall(cpu, 0, 4); // S_OK
						return true;
					}
					mem.writeU32(ppv, 0);
				}
				returnStdcall(cpu, 0x8000_4002, 4); // E_NOINTERFACE
				return true;
			}
			case 'OleLoadPicture': {
				const ppv = readArg(cpu, 4);
				if (ppv !== 0) {
					const vtable = this.getOrCreateComVtable(mem, 'IPicture', [
						'QueryInterface',
						'AddRef',
						'Release',
						'get_Handle',
						'get_hPal',
						'get_Type',
						'get_Width',
						'get_Height',
						'Render',
						'set_hPal',
						'get_CurDC',
						'SelectPicture',
						'get_KeepOriginalFormat',
						'put_KeepOriginalFormat',
						'PictureChanged',
						'SaveAsFile',
						'get_Attributes',
					]);
					if (vtable !== 0) {
						const obj = mem.heapAlloc(8, true);
						mem.writeU32(obj, vtable);
						mem.writeU32(ppv, obj);
						returnStdcall(cpu, 0, 5); // S_OK
						return true;
					}
					mem.writeU32(ppv, 0);
				}
				returnStdcall(cpu, 0x8000_4002, 5); // E_NOINTERFACE
				return true;
			}
			case 'OleIconToCursor': {
				returnStdcall(cpu, readArg(cpu, 1), 2);
				return true;
			}
			case 'OleCreatePropertyFrame': {
				returnStdcall(cpu, 0x8000_4001, 11); // E_NOTIMPL
				return true;
			}
			case 'OleCreatePropertyFrameIndirect': {
				returnStdcall(cpu, 0x8000_4001, 1); // E_NOTIMPL
				return true;
			}
			case 'SysAllocString': {
				const psz = readArg(cpu, 0);
				if (psz === 0) {
					returnStdcall(cpu, 0, 1);
					return true;
				}
				const len = mem.readWString(psz).length;
				returnStdcall(cpu, this.allocBstrLen(mem, psz, len), 1);
				return true;
			}

			case 'SysAllocStringLen': {
				const psz = readArg(cpu, 0);
				const cch = readArg(cpu, 1);
				returnStdcall(cpu, this.allocBstrLen(mem, psz, cch), 2);
				return true;
			}

			case 'SysAllocStringByteLen': {
				const psz = readArg(cpu, 0);
				const len = readArg(cpu, 1) >>> 0;
				const base = mem.heapAlloc(4 + len + 2, true);
				if (base === 0) {
					returnStdcall(cpu, 0, 2);
					return true;
				}
				mem.writeU32(base, len);
				if (psz !== 0 && len > 0) {
					mem.writeBytes(base + 4, mem.readBytes(psz, len));
				}
				returnStdcall(cpu, (base + 4) >>> 0, 2);
				return true;
			}

			case 'SysFreeString': {
				this.freeBstr(mem, readArg(cpu, 0));
				returnStdcall(cpu, 0, 1);
				return true;
			}

			case 'SysStringLen': {
				const bstr = readArg(cpu, 0);
				const len = bstr !== 0 && bstr >= 4 ? (mem.readU32((bstr - 4) >>> 0) >>> 1) : 0;
				returnStdcall(cpu, len, 1);
				return true;
			}

			case 'SysStringByteLen': {
				const bstr = readArg(cpu, 0);
				const len = bstr !== 0 && bstr >= 4 ? mem.readU32((bstr - 4) >>> 0) : 0;
				returnStdcall(cpu, len, 1);
				return true;
			}

			case 'VariantInit': {
				const pvarg = readArg(cpu, 0);
				if (pvarg !== 0) mem.zero(pvarg, 16);
				returnStdcall(cpu, 0, 1);
				return true;
			}

			case 'VariantClear': {
				const pvarg = readArg(cpu, 0);
				if (pvarg === 0) {
					returnStdcall(cpu, E_INVALIDARG, 1);
					return true;
				}
				const vt = mem.readU16(pvarg);
				if (vt === 8) {
					// VT_BSTR
					const bstr = mem.readU32(pvarg + 8);
					this.freeBstr(mem, bstr);
				}
				mem.zero(pvarg, 16);
				returnStdcall(cpu, S_OK, 1);
				return true;
			}

			case 'VariantCopy': {
				const dst = readArg(cpu, 0);
				const src = readArg(cpu, 1);
				if (dst === 0 || src === 0) {
					returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				if (dst !== src) {
					const dstVt = mem.readU16(dst);
					if (dstVt === 8) this.freeBstr(mem, mem.readU32(dst + 8));
					mem.writeBytes(dst, mem.readBytes(src, 16));
					const srcVt = mem.readU16(src);
					if (srcVt === 8) {
						const srcBstr = mem.readU32(src + 8);
						if (srcBstr !== 0) {
							const byteLen = mem.readU32((srcBstr - 4) >>> 0);
							const dup = this.allocBstrLen(mem, srcBstr, byteLen >>> 1);
							if (dup === 0) {
								returnStdcall(cpu, E_OUTOFMEMORY, 2);
								return true;
							}
							mem.writeU32(dst + 8, dup);
						}
					}
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}

			case 'SafeArrayCreate': {
				const vt = readArg(cpu, 0) & 0xffff;
				const cDims = readArg(cpu, 1) & 0xffff;
				const pBounds = readArg(cpu, 2);
				if (cDims === 0 || pBounds === 0) {
					returnStdcall(cpu, 0, 3);
					return true;
				}
				const cbElem = getSafeArrayElemSize(vt);
				let totalElems = 1;
				for (let i = 0; i < cDims; i++) {
					const cElements = mem.readU32(pBounds + i * 8);
					totalElems *= cElements;
				}
				const headerSize = 16 + cDims * 8;
				const psa = mem.heapAlloc(headerSize, true);
				if (psa === 0) {
					returnStdcall(cpu, 0, 3);
					return true;
				}
				const pvData = totalElems > 0 ? mem.heapAlloc(totalElems * cbElem, true) : 0;
				mem.writeU16(psa + 0, cDims);
				mem.writeU16(psa + 2, 0); // fFeatures
				mem.writeU32(psa + 4, cbElem);
				mem.writeU32(psa + 8, 0); // cLocks
				mem.writeU32(psa + 12, pvData);
				// rgsabound is stored in reverse dimension order per Win32 spec
				for (let i = 0; i < cDims; i++) {
					const srcOff = pBounds + (cDims - 1 - i) * 8;
					const dstOff = psa + 16 + i * 8;
					mem.writeU32(dstOff, mem.readU32(srcOff));
					mem.writeU32(dstOff + 4, mem.readU32(srcOff + 4));
				}
				returnStdcall(cpu, psa, 3);
				return true;
			}

			case 'SafeArrayDestroy': {
				const psa = readArg(cpu, 0);
				if (psa !== 0) {
					const pvData = mem.readU32(psa + 12);
					if (pvData !== 0) mem.heapFree(pvData);
					mem.heapFree(psa);
				}
				returnStdcall(cpu, S_OK, 1);
				return true;
			}

			default:
				return false;
		}
	}

	// =========================================================================
	// 3. shlwapi.dll
	// =========================================================================
	private async dispatchShlwapi(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		kernel: NtKernel,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): Promise<boolean> {
		const isWide = fn.endsWith('W');
		const charSize = isWide ? 2 : 1;
		const readS = (addr: number) => (addr === 0 ? '' : isWide ? mem.readWString(addr) : mem.readCString(addr));
		const writeS = (addr: number, text: string, maxChars?: number) =>
			isWide ? mem.writeWString(addr, text, maxChars) : mem.writeCString(addr, text, maxChars);

		switch (fn) {
			case 'wnsprintfA':
			case 'wnsprintfW':
			case 'wvnsprintfA':
			case 'wvnsprintfW': {
				const dstPtr = readArg(cpu, 0);
				const cchDest = readArg(cpu, 1) | 0;
				const fmtPtr = readArg(cpu, 2);
				const isV = fn.startsWith('wvn');
				const fmt = readS(fmtPtr);
				// Minimal printf formatter for %s, %d, %u, %x, %X, %c, %%
				let argOff = 0;
				const basePtr = isV ? readArg(cpu, 3) : (cpu.esp + 4 + 3 * 4) >>> 0;
				const nextU32 = (): number => {
					const v = mem.readU32((basePtr + argOff) >>> 0);
					argOff += 4;
					return v;
				};
				let out = '';
				for (let i = 0; i < fmt.length; i++) {
					if (fmt[i] !== '%' || i + 1 >= fmt.length) {
						out += fmt[i];
						continue;
					}
					i++;
					if (fmt[i] === '%') {
						out += '%';
						continue;
					}
					while (i < fmt.length && /[-+ #0-9.*hlI]/.test(fmt[i])) i++;
					const sp = fmt[i] ?? '';
					if (sp === 'd' || sp === 'i') out += String(nextU32() | 0);
					else if (sp === 'u') out += String(nextU32() >>> 0);
					else if (sp === 'x') out += (nextU32() >>> 0).toString(16);
					else if (sp === 'X') out += (nextU32() >>> 0).toString(16).toUpperCase();
					else if (sp === 'c' || sp === 'C') out += String.fromCharCode(nextU32() & 0xffff);
					else if (sp === 's') {
						const p = nextU32();
						out += p === 0 ? '' : isWide ? mem.readWString(p) : mem.readCString(p);
					} else if (sp === 'S') {
						const p = nextU32();
						out += p === 0 ? '' : isWide ? mem.readCString(p) : mem.readWString(p);
					}
				}
				const clipped = cchDest > 0 ? out.slice(0, cchDest - 1) : '';
				if (dstPtr !== 0 && cchDest > 0) {
					writeS(dstPtr, clipped, cchDest);
				}
				if (isV) {
					returnStdcall(cpu, clipped.length >>> 0, 4);
				} else {
					// wnsprintfA/W is cdecl (caller cleans stack)
					const retAddr = mem.readU32(cpu.esp);
					cpu.esp = (cpu.esp + 4) >>> 0;
					cpu.eax = clipped.length >>> 0;
					cpu.eip = retAddr;
				}
				return true;
			}

			case 'IsOS':
			case 'Ordinal#437': {
				// Windows XP SP3 / NT workstation check (OS_NT=5, OS_PROFESSIONAL=6, OS_XP=27, OS_ANYSERVER=29)
				const dwOS = readArg(cpu, 0) >>> 0;
				const isTrue =
					dwOS === 5 || // OS_NT
					dwOS === 6 || // OS_PROFESSIONAL
					dwOS === 11 || // OS_WIN2000ORGREATER
					dwOS === 25 || // OS_WINXPORGREATER
					dwOS === 27 || // OS_WHISTLERORGREATER
					dwOS === 31; // OS_FASTUSERSWITCHING
				returnStdcall(cpu, isTrue ? 1 : 0, 1);
				return true;
			}

			case 'PathFileExistsA':
			case 'PathFileExistsW': {
				const p = readS(readArg(cpu, 0));
				if (!p) {
					returnStdcall(cpu, 0, 1);
					return true;
				}
				const posix = kernel.objectManager.windowsToPosix(p);
				const exists = await kernel.fs.exists(posix);
				returnStdcall(cpu, exists ? 1 : 0, 1);
				return true;
			}

			case 'PathIsDirectoryA':
			case 'PathIsDirectoryW': {
				const p = readS(readArg(cpu, 0));
				if (!p) {
					returnStdcall(cpu, 0, 1);
					return true;
				}
				const posix = kernel.objectManager.windowsToPosix(p);
				let isDir = false;
				if (await kernel.fs.exists(posix)) {
					try {
						isDir = (await kernel.fs.stat(posix)).isDirectory;
					} catch {
						isDir = false;
					}
				}
				returnStdcall(cpu, isDir ? FileAttributes.FILE_ATTRIBUTE_DIRECTORY : 0, 1);
				return true;
			}

			case 'PathFindFileNameA':
			case 'PathFindFileNameW': {
				const ptr = readArg(cpu, 0);
				if (ptr === 0) {
					returnStdcall(cpu, 0, 1);
					return true;
				}
				const s = readS(ptr);
				const idx = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
				const offset = idx >= 0 && idx + 1 < s.length ? idx + 1 : 0;
				returnStdcall(cpu, (ptr + offset * charSize) >>> 0, 1);
				return true;
			}

			case 'PathFindExtensionA':
			case 'PathFindExtensionW': {
				const ptr = readArg(cpu, 0);
				if (ptr === 0) {
					returnStdcall(cpu, 0, 1);
					return true;
				}
				const s = readS(ptr);
				const sepIdx = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
				const dotIdx = s.lastIndexOf('.');
				const offset = dotIdx > sepIdx ? dotIdx : s.length;
				returnStdcall(cpu, (ptr + offset * charSize) >>> 0, 1);
				return true;
			}

			case 'PathRemoveFileSpecA':
			case 'PathRemoveFileSpecW': {
				const ptr = readArg(cpu, 0);
				if (ptr === 0) {
					returnStdcall(cpu, 0, 1);
					return true;
				}
				const s = readS(ptr);
				const sepIdx = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
				if (sepIdx < 0) {
					writeS(ptr, '');
					returnStdcall(cpu, s.length > 0 ? 1 : 0, 1);
					return true;
				}
				const keepLen = sepIdx === 0 || (sepIdx === 2 && s[1] === ':') ? sepIdx + 1 : sepIdx;
				const next = s.slice(0, keepLen);
				writeS(ptr, next);
				returnStdcall(cpu, next.length !== s.length ? 1 : 0, 1);
				return true;
			}

			case 'PathCombineA':
			case 'PathCombineW': {
				const pDst = readArg(cpu, 0);
				const pDir = readArg(cpu, 1);
				const pFile = readArg(cpu, 2);
				if (pDst === 0) {
					returnStdcall(cpu, 0, 3);
					return true;
				}
				const res = combineWinPath(readS(pDir), readS(pFile));
				writeS(pDst, res, 260);
				returnStdcall(cpu, pDst, 3);
				return true;
			}

			case 'PathAppendA':
			case 'PathAppendW': {
				const pPath = readArg(cpu, 0);
				const pMore = readArg(cpu, 1);
				if (pPath === 0) {
					returnStdcall(cpu, 0, 2);
					return true;
				}
				const res = combineWinPath(readS(pPath), readS(pMore));
				writeS(pPath, res, 260);
				returnStdcall(cpu, 1, 2);
				return true;
			}

			case 'PathIsRelativeA':
			case 'PathIsRelativeW': {
				const s = readS(readArg(cpu, 0));
				const isAbs = s.startsWith('\\') || s.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(s);
				returnStdcall(cpu, isAbs ? 0 : 1, 1);
				return true;
			}

			case 'PathStripPathA':
			case 'PathStripPathW': {
				const ptr = readArg(cpu, 0);
				if (ptr !== 0) {
					const s = readS(ptr);
					const idx = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
					if (idx >= 0) writeS(ptr, s.slice(idx + 1));
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}

			case 'PathAddBackslashA':
			case 'PathAddBackslashW': {
				const ptr = readArg(cpu, 0);
				if (ptr === 0) {
					returnStdcall(cpu, 0, 1);
					return true;
				}
				let s = readS(ptr);
				if (s.length > 0 && !s.endsWith('\\')) {
					s += '\\';
					writeS(ptr, s);
				}
				returnStdcall(cpu, (ptr + s.length * charSize) >>> 0, 1);
				return true;
			}

			case 'PathRemoveBackslashA':
			case 'PathRemoveBackslashW': {
				const ptr = readArg(cpu, 0);
				if (ptr === 0) {
					returnStdcall(cpu, 0, 1);
					return true;
				}
				let s = readS(ptr);
				if (s.length > 1 && s.endsWith('\\') && !(s.length === 3 && s[1] === ':')) {
					s = s.slice(0, -1);
					writeS(ptr, s);
				}
				returnStdcall(cpu, (ptr + s.length * charSize) >>> 0, 1);
				return true;
			}

			case 'StrStrA':
			case 'StrStrW': {
				const pFirst = readArg(cpu, 0);
				const pSrch = readArg(cpu, 1);
				if (pFirst === 0 || pSrch === 0) {
					returnStdcall(cpu, 0, 2);
					return true;
				}
				const idx = readS(pFirst).indexOf(readS(pSrch));
				returnStdcall(cpu, idx >= 0 ? (pFirst + idx * charSize) >>> 0 : 0, 2);
				return true;
			}

			case 'StrStrIA':
			case 'StrStrIW': {
				const pFirst = readArg(cpu, 0);
				const pSrch = readArg(cpu, 1);
				if (pFirst === 0 || pSrch === 0) {
					returnStdcall(cpu, 0, 2);
					return true;
				}
				const idx = readS(pFirst).toLowerCase().indexOf(readS(pSrch).toLowerCase());
				returnStdcall(cpu, idx >= 0 ? (pFirst + idx * charSize) >>> 0 : 0, 2);
				return true;
			}

			case 'StrCmpIA':
			case 'StrCmpIW': {
				const s1 = readS(readArg(cpu, 0)).toLowerCase();
				const s2 = readS(readArg(cpu, 1)).toLowerCase();
				returnStdcall(cpu, s1 < s2 ? -1 : s1 > s2 ? 1 : 0, 2);
				return true;
			}

			case 'StrCmpNIA':
			case 'StrCmpNIW': {
				const n = readArg(cpu, 2);
				const s1 = readS(readArg(cpu, 0)).slice(0, n).toLowerCase();
				const s2 = readS(readArg(cpu, 1)).slice(0, n).toLowerCase();
				returnStdcall(cpu, s1 < s2 ? -1 : s1 > s2 ? 1 : 0, 3);
				return true;
			}

			case 'StrCpyNW': {
				const dst = readArg(cpu, 0);
				const src = readArg(cpu, 1);
				const cchMax = readArg(cpu, 2);
				if (dst !== 0 && cchMax > 0) {
					mem.writeWString(dst, src !== 0 ? mem.readWString(src) : '', cchMax);
				}
				returnStdcall(cpu, dst, 3);
				return true;
			}

			case 'StrCatBuffA':
			case 'StrCatBuffW': {
				const dst = readArg(cpu, 0);
				const src = readArg(cpu, 1);
				const cchMax = readArg(cpu, 2);
				if (dst !== 0 && cchMax > 0) {
					const combined = readS(dst) + readS(src);
					writeS(dst, combined, cchMax);
				}
				returnStdcall(cpu, dst, 3);
				return true;
			}

			case 'SHQueryValueExA':
			case 'SHQueryValueExW': {
				const hkey = readArg(cpu, 0);
				const valName = readS(readArg(cpu, 1));
				const pdwType = readArg(cpu, 3);
				const pvData = readArg(cpu, 4);
				const pcbData = readArg(cpu, 5);
				const res = this.shRegQuery(kernel, mem, hkey, '', valName, pdwType, pvData, pcbData, isWide);
				returnStdcall(cpu, res, 6);
				return true;
			}

			case 'SHGetValueA':
			case 'SHGetValueW': {
				const hkey = readArg(cpu, 0);
				const subKey = readS(readArg(cpu, 1));
				const valName = readS(readArg(cpu, 2));
				const pdwType = readArg(cpu, 3);
				const pvData = readArg(cpu, 4);
				const pcbData = readArg(cpu, 5);
				const res = this.shRegQuery(kernel, mem, hkey, subKey, valName, pdwType, pvData, pcbData, isWide);
				returnStdcall(cpu, res, 6);
				return true;
			}

			case 'SHRegGetValueA':
			case 'SHRegGetValueW': {
				const hkey = readArg(cpu, 0);
				const subKey = readS(readArg(cpu, 1));
				const valName = readS(readArg(cpu, 2));
				const pdwType = readArg(cpu, 4);
				const pvData = readArg(cpu, 5);
				const pcbData = readArg(cpu, 6);
				const res = this.shRegQuery(kernel, mem, hkey, subKey, valName, pdwType, pvData, pcbData, isWide);
				returnStdcall(cpu, res, 7);
				return true;
			}

			case 'SHSetValueA':
			case 'SHSetValueW': {
				const hkey = readArg(cpu, 0);
				const subKey = readS(readArg(cpu, 1));
				const valName = readS(readArg(cpu, 2));
				const dwType = readArg(cpu, 3);
				const pvData = readArg(cpu, 4);
				const cbData = readArg(cpu, 5);
				const root = hkeyToRootPath(hkey, kernel);
				if (!root) {
					returnStdcall(cpu, ERROR_FILE_NOT_FOUND, 6);
					return true;
				}
				const fullPath = subKey ? `${root}\\${subKey}` : root;
				kernel.registry.createKey(fullPath);
				const raw = pvData !== 0 && cbData > 0 ? mem.readBytes(pvData, cbData) : new Uint8Array(0);
				kernel.registry.setValue(fullPath, valName, decodeRegValueBytes(dwType, raw, isWide));
				await kernel.registry.save(kernel.fs);
				returnStdcall(cpu, ERROR_SUCCESS, 6);
				return true;
			}

			case 'SHDeleteKeyA':
			case 'SHDeleteKeyW': {
				const hkey = readArg(cpu, 0);
				const subKey = readS(readArg(cpu, 1));
				const root = hkeyToRootPath(hkey, kernel);
				if (!root) {
					returnStdcall(cpu, ERROR_FILE_NOT_FOUND, 2);
					return true;
				}
				const fullPath = subKey ? `${root}\\${subKey}` : root;
				const ok = kernel.registry.deleteKey(fullPath);
				if (ok) await kernel.registry.save(kernel.fs);
				returnStdcall(cpu, ok ? ERROR_SUCCESS : ERROR_FILE_NOT_FOUND, 2);
				return true;
			}

			default:
				return false;
		}
	}

	private shRegQuery(
		kernel: NtKernel,
		mem: GuestMemory,
		hkey: number,
		subKey: string,
		valName: string,
		pdwType: number,
		pvData: number,
		pcbData: number,
		isWide: boolean,
	): number {
		const root = hkeyToRootPath(hkey, kernel);
		if (!root) return ERROR_FILE_NOT_FOUND;
		const fullPath = subKey ? `${root}\\${subKey}` : root;
		const val = kernel.registry.queryValue(fullPath, valName);
		if (!val) return ERROR_FILE_NOT_FOUND;
		const bytes = encodeRegValueBytes(val, isWide);
		if (pdwType !== 0) mem.writeU32(pdwType, val.type);
		const avail = pcbData !== 0 ? mem.readU32(pcbData) : 0;
		if (pcbData !== 0) mem.writeU32(pcbData, bytes.length);
		if (pvData !== 0) {
			if (avail < bytes.length) return ERROR_MORE_DATA;
			mem.writeBytes(pvData, bytes);
		}
		return ERROR_SUCCESS;
	}

	// =========================================================================
	// 4. version.dll
	// =========================================================================
	private dispatchVersion(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		kernel: NtKernel,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const isWide = fn.endsWith('W');
		const VERSION_BLOCK_SIZE = 256;

		switch (fn) {
			case 'GetFileVersionInfoSizeA':
			case 'GetFileVersionInfoSizeW': {
				const pHandle = readArg(cpu, 1);
				if (pHandle !== 0) mem.writeU32(pHandle, 0);
				returnStdcall(cpu, VERSION_BLOCK_SIZE, 2);
				return true;
			}

			case 'GetFileVersionInfoA':
			case 'GetFileVersionInfoW': {
				const dwLen = readArg(cpu, 2);
				const lpData = readArg(cpu, 3);
				if (lpData === 0 || dwLen < 52) {
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const profile = WINDOWS_VERSION_PROFILES[kernel.registry.getWindowsVersionKey()];
				const build = Number.parseInt(profile.buildNumber, 10) || 26100;
				const verMS = ((profile.majorVersion & 0xffff) << 16) | (profile.minorVersion & 0xffff);
				const verLS = ((build & 0xffff) << 16) | 0;

				mem.zero(lpData, Math.min(dwLen, VERSION_BLOCK_SIZE));
				// VS_FIXEDFILEINFO at offset 0 (52 bytes)
				mem.writeU32(lpData + 0, 0xfeef_04bd); // dwSignature
				mem.writeU32(lpData + 4, 0x0001_0000); // dwStrucVersion
				mem.writeU32(lpData + 8, verMS); // dwFileVersionMS
				mem.writeU32(lpData + 12, verLS); // dwFileVersionLS
				mem.writeU32(lpData + 16, verMS); // dwProductVersionMS
				mem.writeU32(lpData + 20, verLS); // dwProductVersionLS
				mem.writeU32(lpData + 24, 0x3f); // dwFileFlagsMask
				mem.writeU32(lpData + 28, 0); // dwFileFlags
				mem.writeU32(lpData + 32, 0x0004_0004); // VOS_NT_WINDOWS32
				mem.writeU32(lpData + 36, 1); // VFT_APP
				mem.writeU32(lpData + 40, 0); // dwFileSubtype
				mem.writeU32(lpData + 44, 0); // dwFileDateMS
				mem.writeU32(lpData + 48, 0); // dwFileDateLS
				// Translation table at offset 64 (4 bytes: US English Unicode)
				if (dwLen >= 68) {
					mem.writeU16(lpData + 64, 0x0409);
					mem.writeU16(lpData + 66, 0x04b0);
				}
				returnStdcall(cpu, 1, 4);
				return true;
			}

			case 'VerQueryValueA':
			case 'VerQueryValueW': {
				const pBlock = readArg(cpu, 0);
				const pSub = readArg(cpu, 1);
				const ppBuf = readArg(cpu, 2);
				const pLen = readArg(cpu, 3);
				if (pBlock === 0 || pSub === 0 || ppBuf === 0) {
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const sub = (isWide ? mem.readWString(pSub) : mem.readCString(pSub)).toLowerCase();
				if (sub === '\\' || sub === '') {
					mem.writeU32(ppBuf, pBlock);
					if (pLen !== 0) mem.writeU32(pLen, 52);
					returnStdcall(cpu, 1, 4);
					return true;
				}
				if (sub.includes('translation')) {
					mem.writeU32(ppBuf, pBlock + 64);
					if (pLen !== 0) mem.writeU32(pLen, 4);
					returnStdcall(cpu, 1, 4);
					return true;
				}
				if (sub.includes('stringfileinfo')) {
					const profile = WINDOWS_VERSION_PROFILES[kernel.registry.getWindowsVersionKey()];
					const text = sub.includes('companyname')
						? 'LiberNT'
						: sub.includes('productname')
							? profile.productName
							: `${profile.majorVersion}.${profile.minorVersion}.${profile.buildNumber}.0`;
					const addr = isWide ? mem.allocStaticStringW(text) : mem.allocStaticStringA(text);
					mem.writeU32(ppBuf, addr);
					if (pLen !== 0) mem.writeU32(pLen, text.length + 1);
					returnStdcall(cpu, 1, 4);
					return true;
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}

			default:
				return false;
		}
	}

	// =========================================================================
	// 5. uxtheme.dll
	// =========================================================================
	private dispatchUxtheme(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		kernel: NtKernel,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'IsThemeActive':
			case 'IsAppThemed':
				returnStdcall(cpu, this.isClassicUnthemedEra() ? 0 : 1, 0);
				return true;

			case 'OpenThemeData':
			case 'OpenThemeDataForDpi': {
				const argc = fn === 'OpenThemeDataForDpi' ? 3 : 2;
				const classPtr = readArg(cpu, 1);
				const classList = classPtr !== 0 ? mem.readWString(classPtr) : '';
				const hTheme = this.allocHandle();
				this.themeHandles.set(hTheme, classList);
				const hwnd = readArg(cpu, 0) >>> 0;
				if (hwnd !== 0) this.windowThemes.set(hwnd, hTheme);
				returnStdcall(cpu, hTheme, argc);
				return true;
			}

			case 'CloseThemeData': {
				const hTheme = readArg(cpu, 0) >>> 0;
				this.themeHandles.delete(hTheme);
				for (const [hwnd, h] of this.windowThemes) if (h === hTheme) this.windowThemes.delete(hwnd);
				returnStdcall(cpu, S_OK, 1);
				return true;
			}

			case 'DrawThemeBackground': {
				const hTheme = readArg(cpu, 0) >>> 0;
				const hdc = readArg(cpu, 1) >>> 0;
				const partId = readArg(cpu, 2) | 0;
				const stateId = readArg(cpu, 3) | 0;
				const pRect = readArg(cpu, 4) >>> 0;
				const pClipRect = readArg(cpu, 5) >>> 0;
				if (this.drawThemeBackgroundCallback && hdc !== 0 && pRect !== 0) {
					const classList = this.themeHandles.get(hTheme) ?? '';
					const rect = {
						left: mem.readI32(pRect + 0),
						top: mem.readI32(pRect + 4),
						right: mem.readI32(pRect + 8),
						bottom: mem.readI32(pRect + 12),
					};
					const clipRect =
						pClipRect !== 0
							? {
									left: mem.readI32(pClipRect + 0),
									top: mem.readI32(pClipRect + 4),
									right: mem.readI32(pClipRect + 8),
									bottom: mem.readI32(pClipRect + 12),
								}
							: null;
					this.drawThemeBackgroundCallback(classList, hdc, partId, stateId, rect, clipRect);
				}
				returnStdcall(cpu, S_OK, 6);
				return true;
			}

			case 'DrawThemeText':
				returnStdcall(cpu, S_OK, 9);
				return true;

			case 'DrawThemeTextEx': {
				// HRESULT DrawThemeTextEx(hTheme, hdc, iPartId, iStateId, pszText, cchText, dwFlags, pRect, pOptions) -> 9 args
				returnStdcall(cpu, S_OK, 9);
				return true;
			}

			case 'GetThemeTextExtent': {
				// HRESULT GetThemeTextExtent(hTheme, hdc, iPartId, iStateId, pszText, cchCharCount, dwTextFlags, pBoundingRect, pExtentRect) -> 9 args
				const pszText = readArg(cpu, 4) >>> 0;
				const cch = readArg(cpu, 5) | 0;
				const pExtent = readArg(cpu, 8) >>> 0;
				const text = pszText !== 0 ? mem.readWString(pszText, cch > 0 ? cch : 256) : '';
				const len = cch > 0 ? Math.min(cch, text.length) : text.length;
				if (pExtent !== 0) {
					const w = Math.max(8, len * 7 + 8);
					const h = 16;
					mem.writeU32(pExtent + 0, 0);
					mem.writeU32(pExtent + 4, 0);
					mem.writeU32(pExtent + 8, w >>> 0);
					mem.writeU32(pExtent + 12, h >>> 0);
				}
				returnStdcall(cpu, S_OK, 9);
				return true;
			}

			case 'GetThemeBackgroundContentRect': {
				// HRESULT GetThemeBackgroundContentRect(hTheme, hdc, iPartId, iStateId, pBoundingRect, pContentRect) -> 6 args
				const pBounding = readArg(cpu, 4) >>> 0;
				const pContent = readArg(cpu, 5) >>> 0;
				if (pBounding !== 0 && pContent !== 0) {
					const l = mem.readI32(pBounding + 0);
					const t = mem.readI32(pBounding + 4);
					const r = mem.readI32(pBounding + 8);
					const b = mem.readI32(pBounding + 12);
					mem.writeU32(pContent + 0, (l + 2) >>> 0);
					mem.writeU32(pContent + 4, (t + 2) >>> 0);
					mem.writeU32(pContent + 8, Math.max(l + 2, r - 2) >>> 0);
					mem.writeU32(pContent + 12, Math.max(t + 2, b - 2) >>> 0);
				}
				returnStdcall(cpu, S_OK, 6);
				return true;
			}

			case 'GetThemeMargins': {
				// HRESULT GetThemeMargins(hTheme, hdc, iPartId, iStateId, iPropId, prc, pMargins) -> 7 args
				const pMargins = readArg(cpu, 6) >>> 0;
				if (pMargins !== 0) {
					mem.writeU32(pMargins + 0, 4);
					mem.writeU32(pMargins + 4, 4);
					mem.writeU32(pMargins + 8, 2);
					mem.writeU32(pMargins + 12, 2);
				}
				returnStdcall(cpu, S_OK, 7);
				return true;
			}

			case 'GetThemeFont': {
				// HRESULT GetThemeFont(hTheme, hdc, iPartId, iStateId, iPropId, pFont) -> 6 args
				const pFont = readArg(cpu, 5) >>> 0;
				if (pFont !== 0) {
					for (let i = 0; i < 92; i += 4) mem.writeU32((pFont + i) >>> 0, 0);
					const p = this.themeCompatProfile;
					const face =
						p === 'win31' || p === 'win95' || p === 'win98' || p === 'winme' || p === 'winnt4'
							? 'MS Sans Serif'
							: p === 'win2k' || p === 'winxp'
								? 'Tahoma'
								: 'Segoe UI';
					mem.writeU32(pFont + 0, (-12) >>> 0);
					mem.writeU32(pFont + 16, 400);
					mem.writeU8(pFont + 23, 1);
					mem.writeWString((pFont + 28) >>> 0, face);
				}
				returnStdcall(cpu, S_OK, 6);
				return true;
			}

			case 'GetThemeMetric': {
				// HRESULT GetThemeMetric(hTheme, hdc, iPartId, iStateId, iPropId, piVal) -> 6 args
				const piVal = readArg(cpu, 5) >>> 0;
				if (piVal !== 0) mem.writeU32(piVal, 16);
				returnStdcall(cpu, S_OK, 6);
				return true;
			}

			case 'GetThemeColor': {
				const propId = readArg(cpu, 3);
				const pColor = readArg(cpu, 4);
				if (pColor !== 0) {
					// TMT_TEXTCOLOR = 3803 -> COLOR_WINDOWTEXT, TMT_FILLCOLOR = 3802 -> COLOR_3DFACE
					mem.writeU32(
						pColor,
						propId === 3803 ? this.resolveThemeSysColor(8) : this.resolveThemeSysColor(15),
					);
				}
				returnStdcall(cpu, S_OK, 5);
				return true;
			}

			case 'GetThemeSysColor': {
				const colorId = readArg(cpu, 1);
				returnStdcall(cpu, this.resolveThemeSysColor(colorId), 2);
				return true;
			}

			case 'GetThemePartSize': {
				const hTheme = readArg(cpu, 0) >>> 0;
				const cls = (this.themeHandles.get(hTheme) ?? '').toLowerCase();
				const pSize = readArg(cpu, 6);
				if (pSize !== 0) {
					if (cls.includes('start')) {
						mem.writeU32(pSize + 0, 54);
						mem.writeU32(pSize + 4, 40);
					} else if (cls.includes('taskbar') || cls.includes('traynotify') || cls.includes('taskband')) {
						mem.writeU32(pSize + 0, 40);
						mem.writeU32(pSize + 4, 40);
					} else if (cls.includes('clock')) {
						mem.writeU32(pSize + 0, 68);
						mem.writeU32(pSize + 4, 40);
					} else {
						mem.writeU32(pSize + 0, 24);
						mem.writeU32(pSize + 4, 24);
					}
				}
				returnStdcall(cpu, S_OK, 7);
				return true;
			}

			case 'DrawThemeParentBackground':
				returnStdcall(cpu, S_OK, 3);
				return true;

			case 'DrawThemeParentBackgroundEx': {
				// HRESULT DrawThemeParentBackgroundEx(hwnd, hdc, dwFlags, prc) -> valid flags are 0x1..0x4
				const dwFlags = readArg(cpu, 2) >>> 0;
				if ((dwFlags & ~0x7) !== 0) {
					returnStdcall(cpu, 0x8007_0057, 4); // E_INVALIDARG
					return true;
				}
				returnStdcall(cpu, S_OK, 4);
				return true;
			}

			case 'GetCurrentThemeName': {
				// HRESULT GetCurrentThemeName(LPWSTR pszThemeFileName, int cchMaxNameChars, LPWSTR pszColorBuff, int cchMaxColorChars, LPWSTR pszSizeBuff, int cchMaxSizeChars)
				const pszFile = readArg(cpu, 0) >>> 0;
				const cchFile = readArg(cpu, 1) | 0;
				const pszColor = readArg(cpu, 2) >>> 0;
				const cchColor = readArg(cpu, 3) | 0;
				const pszSize = readArg(cpu, 4) >>> 0;
				const cchSize = readArg(cpu, 5) | 0;
				if (pszFile === 0) {
					returnStdcall(cpu, 0x8000_4003, 6); // E_POINTER
					return true;
				}
				const themeKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\ThemeManager';
				const active = kernel.registry.queryString(themeKey, 'ThemeActive', '0');
				const rawDll = kernel.registry.queryString(themeKey, 'DllName', '');
				if (active !== '1' || rawDll === '') {
					returnStdcall(cpu, 0x8007_0490, 6); // HRESULT_FROM_WIN32(ERROR_NOT_FOUND)
					return true;
				}
				const winDir = kernel.registry.queryString(
					'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion',
					'SystemRoot',
					'C:\\WINDOWS',
				);
				const expandedDll = rawDll.replace(/%(SystemRoot|windir)%/gi, winDir);
				if (cchFile > 0) {
					mem.writeWString(pszFile, expandedDll, cchFile);
				}
				if (pszColor !== 0 && cchColor > 0) {
					mem.writeWString(pszColor, kernel.registry.queryString(themeKey, 'ColorName', ''), cchColor);
				}
				if (pszSize !== 0 && cchSize > 0) {
					mem.writeWString(pszSize, kernel.registry.queryString(themeKey, 'SizeName', ''), cchSize);
				}
				returnStdcall(cpu, S_OK, 6);
				return true;
			}

			case 'SetWindowTheme':
				returnStdcall(cpu, S_OK, 3);
				return true;

			case 'EnableThemeDialogTexture':
				returnStdcall(cpu, S_OK, 2);
				return true;

			default:
				return false;
		}
	}

	// =========================================================================
	// 6. imm32.dll
	// =========================================================================
	private dispatchImm32(
		fn: string,
		cpu: X86Cpu,
		_mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'ImmGetContext': {
				const hwnd = readArg(cpu, 0) >>> 0;
				let himc = this.hwndImmMap.get(hwnd);
				if (himc === undefined) {
					himc = this.allocHandle();
					this.hwndImmMap.set(hwnd, himc);
					this.immContexts.set(himc, { open: false });
				}
				returnStdcall(cpu, himc, 1);
				return true;
			}

			case 'ImmReleaseContext':
				returnStdcall(cpu, 1, 2);
				return true;

			case 'ImmAssociateContext': {
				const hwnd = readArg(cpu, 0) >>> 0;
				const nextHimc = readArg(cpu, 1) >>> 0;
				const prev = this.hwndImmMap.get(hwnd) ?? 0;
				if (nextHimc === 0) {
					this.hwndImmMap.delete(hwnd);
				} else {
					this.hwndImmMap.set(hwnd, nextHimc);
					if (!this.immContexts.has(nextHimc)) this.immContexts.set(nextHimc, { open: false });
				}
				returnStdcall(cpu, prev, 2);
				return true;
			}

			case 'ImmGetCompositionStringA':
			case 'ImmGetCompositionStringW':
				returnStdcall(cpu, 0, 4);
				return true;

			case 'ImmSetOpenStatus': {
				const himc = readArg(cpu, 0) >>> 0;
				const open = readArg(cpu, 1) !== 0;
				const st = this.immContexts.get(himc);
				if (st) st.open = open;
				else this.immContexts.set(himc, { open });
				returnStdcall(cpu, 1, 2);
				return true;
			}

			case 'ImmGetOpenStatus': {
				const himc = readArg(cpu, 0) >>> 0;
				const st = this.immContexts.get(himc);
				returnStdcall(cpu, st?.open ? 1 : 0, 1);
				return true;
			}

			case 'ImmNotifyIME':
				returnStdcall(cpu, 1, 4);
				return true;

			default:
				return false;
		}
	}

	// =========================================================================
	// 7a. bcrypt.dll
	// =========================================================================
	private async dispatchBcrypt(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): Promise<boolean> {
		switch (fn) {
			case 'BCryptGenRandom': {
				const pBuf = readArg(cpu, 1);
				const cbBuf = readArg(cpu, 2);
				if (pBuf === 0 && cbBuf > 0) {
					returnStdcall(cpu, STATUS_INVALID_PARAMETER, 4);
					return true;
				}
				if (cbBuf > 0) {
					const tmp = new Uint8Array(cbBuf);
					fillCryptoRandom(tmp);
					mem.writeBytes(pBuf, tmp);
				}
				returnStdcall(cpu, STATUS_SUCCESS, 4);
				return true;
			}

			case 'BCryptOpenAlgorithmProvider': {
				const phAlg = readArg(cpu, 0);
				const algId = mem.readWString(readArg(cpu, 1)) || 'SHA256';
				if (phAlg === 0) {
					returnStdcall(cpu, STATUS_INVALID_PARAMETER, 4);
					return true;
				}
				const h = this.allocHandle();
				this.bcryptAlgs.set(h, { algId });
				mem.writeU32(phAlg, h);
				returnStdcall(cpu, STATUS_SUCCESS, 4);
				return true;
			}

			case 'BCryptCloseAlgorithmProvider': {
				this.bcryptAlgs.delete(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, STATUS_SUCCESS, 2);
				return true;
			}

			case 'BCryptGetProperty': {
				const hObj = readArg(cpu, 0) >>> 0;
				const propName = mem.readWString(readArg(cpu, 1));
				const pbOut = readArg(cpu, 2);
				const cbOut = readArg(cpu, 3);
				const pcbResult = readArg(cpu, 4);
				const alg = this.bcryptAlgs.get(hObj)?.algId ?? this.bcryptHashes.get(hObj)?.algId ?? 'SHA256';
				let val = 0;
				if (propName === 'HashDigestLength') {
					val = getHashDigestLength(alg);
				} else if (propName === 'ObjectLength') {
					val = 256;
				} else {
					returnStdcall(cpu, STATUS_NOT_IMPLEMENTED, 6);
					return true;
				}
				if (pcbResult !== 0) mem.writeU32(pcbResult, 4);
				if (pbOut !== 0) {
					if (cbOut < 4) {
						returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 6);
						return true;
					}
					mem.writeU32(pbOut, val);
				}
				returnStdcall(cpu, STATUS_SUCCESS, 6);
				return true;
			}

			case 'BCryptCreateHash': {
				const hAlg = readArg(cpu, 0) >>> 0;
				const phHash = readArg(cpu, 1);
				if (phHash === 0) {
					returnStdcall(cpu, STATUS_INVALID_PARAMETER, 7);
					return true;
				}
				const alg = this.bcryptAlgs.get(hAlg)?.algId ?? 'SHA256';
				const h = this.allocHandle();
				this.bcryptHashes.set(h, { algId: alg, chunks: [] });
				mem.writeU32(phHash, h);
				returnStdcall(cpu, STATUS_SUCCESS, 7);
				return true;
			}

			case 'BCryptHashData': {
				const hHash = readArg(cpu, 0) >>> 0;
				const pbIn = readArg(cpu, 1);
				const cbIn = readArg(cpu, 2);
				const entry = this.bcryptHashes.get(hHash);
				if (!entry) {
					returnStdcall(cpu, STATUS_INVALID_HANDLE, 4);
					return true;
				}
				if (pbIn !== 0 && cbIn > 0) {
					entry.chunks.push(mem.readBytes(pbIn, cbIn));
				}
				returnStdcall(cpu, STATUS_SUCCESS, 4);
				return true;
			}

			case 'BCryptFinishHash': {
				const hHash = readArg(cpu, 0) >>> 0;
				const pbOut = readArg(cpu, 1);
				const cbOut = readArg(cpu, 2);
				const entry = this.bcryptHashes.get(hHash);
				if (!entry) {
					returnStdcall(cpu, STATUS_INVALID_HANDLE, 4);
					return true;
				}
				const digest = await computeDigest(entry.algId, concatBytes(entry.chunks));
				if (pbOut === 0 || cbOut < digest.length) {
					returnStdcall(cpu, STATUS_BUFFER_TOO_SMALL, 4);
					return true;
				}
				mem.writeBytes(pbOut, digest);
				returnStdcall(cpu, STATUS_SUCCESS, 4);
				return true;
			}

			case 'BCryptDestroyHash': {
				this.bcryptHashes.delete(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, STATUS_SUCCESS, 1);
				return true;
			}

			default:
				return false;
		}
	}

	// =========================================================================
	// 7b. crypt32.dll (CryptoAPI provider & random)
	// =========================================================================
	private dispatchCrypt32(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'CryptAcquireContextA':
			case 'CryptAcquireContextW': {
				const phProv = readArg(cpu, 0);
				if (phProv === 0) {
					returnStdcall(cpu, 0, 5);
					return true;
				}
				const h = this.allocHandle();
				this.cryptProvs.add(h);
				mem.writeU32(phProv, h);
				returnStdcall(cpu, 1, 5);
				return true;
			}

			case 'CryptGenRandom': {
				const dwLen = readArg(cpu, 1);
				const pBuf = readArg(cpu, 2);
				if (pBuf !== 0 && dwLen > 0) {
					const tmp = new Uint8Array(dwLen);
					fillCryptoRandom(tmp);
					mem.writeBytes(pBuf, tmp);
				}
				returnStdcall(cpu, 1, 3);
				return true;
			}

			case 'CryptReleaseContext': {
				this.cryptProvs.delete(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, 1, 2);
				return true;
			}

			default:
				return false;
		}
	}

	// =========================================================================
	// 8a. psapi.dll
	// =========================================================================
	private dispatchPsapi(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		kernel: NtKernel,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const isWide = fn.endsWith('W');
		switch (fn) {
			case 'EnumProcesses': {
				const pIds = readArg(cpu, 0);
				const cb = readArg(cpu, 1);
				const pNeeded = readArg(cpu, 2);
				const procs = this.listLiveProcesses(kernel);
				const maxCount = cb >>> 2;
				const count = Math.min(procs.length, maxCount);
				if (pIds !== 0) {
					for (let i = 0; i < count; i++) {
						mem.writeU32(pIds + i * 4, procs[i].pid >>> 0);
					}
				}
				if (pNeeded !== 0) mem.writeU32(pNeeded, count * 4);
				returnStdcall(cpu, 1, 3);
				return true;
			}

			case 'EnumProcessModules': {
				const pMods = readArg(cpu, 1);
				const cb = readArg(cpu, 2);
				const pNeeded = readArg(cpu, 3);
				const imgBase = mem.readU32(PEB_ADDR + 0x08) || 0x0040_0000;
				if (pMods !== 0 && cb >= 4) mem.writeU32(pMods, imgBase);
				if (pNeeded !== 0) mem.writeU32(pNeeded, 4);
				returnStdcall(cpu, 1, 4);
				return true;
			}

			case 'GetModuleBaseNameA':
			case 'GetModuleBaseNameW': {
				const pBuf = readArg(cpu, 2);
				const nSize = readArg(cpu, 3);
				if (pBuf === 0 || nSize === 0) {
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const name = 'app.exe';
				const written = isWide ? mem.writeWString(pBuf, name, nSize) : mem.writeCString(pBuf, name, nSize);
				returnStdcall(cpu, written, 4);
				return true;
			}

			case 'GetModuleFileNameExA':
			case 'GetModuleFileNameExW': {
				const pBuf = readArg(cpu, 2);
				const nSize = readArg(cpu, 3);
				if (pBuf === 0 || nSize === 0) {
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const path = 'C:\\app.exe';
				const written = isWide ? mem.writeWString(pBuf, path, nSize) : mem.writeCString(pBuf, path, nSize);
				returnStdcall(cpu, written, 4);
				return true;
			}

			case 'GetProcessMemoryInfo': {
				const pCounters = readArg(cpu, 1);
				const cb = readArg(cpu, 2);
				if (pCounters === 0 || cb < 40) {
					returnStdcall(cpu, 0, 3);
					return true;
				}
				const ws = mem.byteLength >>> 0;
				mem.zero(pCounters, Math.min(cb, 40));
				mem.writeU32(pCounters + 0, Math.min(cb, 40));
				mem.writeU32(pCounters + 4, 64); // PageFaultCount
				mem.writeU32(pCounters + 8, ws); // PeakWorkingSetSize
				mem.writeU32(pCounters + 12, ws); // WorkingSetSize
				mem.writeU32(pCounters + 32, ws); // PagefileUsage
				mem.writeU32(pCounters + 36, ws); // PeakPagefileUsage
				returnStdcall(cpu, 1, 3);
				return true;
			}

			case 'GetModuleInformation': {
				const hMod = readArg(cpu, 1);
				const pModInfo = readArg(cpu, 2);
				const cb = readArg(cpu, 3);
				if (pModInfo === 0 || cb < 12) {
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const base = hMod || mem.readU32(PEB_ADDR + 0x08) || 0x0040_0000;
				mem.writeU32(pModInfo + 0, base);
				mem.writeU32(pModInfo + 4, 0x0001_0000);
				mem.writeU32(pModInfo + 8, base + 0x1000);
				returnStdcall(cpu, 1, 4);
				return true;
			}

			case 'QueryFullProcessImageNameA':
			case 'QueryFullProcessImageNameW': {
				const lpExeName = readArg(cpu, 2);
				const lpdwSize = readArg(cpu, 3);
				const maxChars = lpdwSize !== 0 ? mem.readU32(lpdwSize) >>> 0 : 0;
				const path = 'C:\\Windows\\explorer.exe';
				if (lpExeName === 0 || lpdwSize === 0 || maxChars === 0) {
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const out = path.slice(0, Math.max(0, maxChars - 1));
				if (isWide) {
					mem.writeWString(lpExeName, out);
				} else {
					mem.writeCString(lpExeName, out);
				}
				mem.writeU32(lpdwSize, out.length >>> 0);
				returnStdcall(cpu, 1, 4);
				return true;
			}

			default:
				return false;
		}
	}

	// =========================================================================
	// 8b. dbghelp.dll
	// =========================================================================
	private dispatchDbghelp(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'SymInitialize':
				returnStdcall(cpu, 1, 3);
				return true;

			case 'SymCleanup':
				returnStdcall(cpu, 1, 1);
				return true;

			case 'SymFromAddr': {
				// (hProcess, AddrLo, AddrHi, pdwDisplacement, pSymbol) -> 5 stack dwords
				const pDisp = readArg(cpu, 3);
				if (pDisp !== 0) mem.writeU64(pDisp, 0n);
				returnStdcall(cpu, 0, 5);
				return true;
			}

			default:
				return false;
		}
	}

	// =========================================================================
	// 8c. iphlpapi.dll
	// =========================================================================
	private dispatchIphlpapi(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'GetAdaptersInfo': {
				const pInfo = readArg(cpu, 0);
				const pSize = readArg(cpu, 1);
				const STRUCT_SIZE = 640;
				if (pSize === 0) {
					returnStdcall(cpu, 87, 2);
					return true;
				}
				const avail = mem.readU32(pSize);
				mem.writeU32(pSize, STRUCT_SIZE);
				if (pInfo === 0 || avail < STRUCT_SIZE) {
					returnStdcall(cpu, ERROR_BUFFER_OVERFLOW, 2);
					return true;
				}
				mem.zero(pInfo, STRUCT_SIZE);
				mem.writeU32(pInfo + 0, 0); // Next
				mem.writeU32(pInfo + 4, 1); // ComboIndex
				mem.writeCString(pInfo + 8, '{LIBERNT-VIRTUAL-ETH0}', 260);
				mem.writeCString(pInfo + 268, 'LiberNT Virtual Ethernet Adapter', 132);
				mem.writeU32(pInfo + 400, 6); // AddressLength
				mem.writeBytes(pInfo + 404, new Uint8Array([0x02, 0x00, 0x56, 0x49, 0x42, 0x45]));
				mem.writeU32(pInfo + 412, 1); // Index
				mem.writeU32(pInfo + 416, 6); // MIB_IF_TYPE_ETHERNET
				mem.writeU32(pInfo + 420, 1); // DhcpEnabled
				// IpAddressList at +428: Next(4), IpAddress(16), IpMask(16), Context(4)
				mem.writeCString(pInfo + 432, '10.0.2.15', 16);
				mem.writeCString(pInfo + 448, '255.255.255.0', 16);
				// GatewayList at +468
				mem.writeCString(pInfo + 472, '10.0.2.2', 16);
				mem.writeCString(pInfo + 488, '255.255.255.0', 16);
				returnStdcall(cpu, ERROR_SUCCESS, 2);
				return true;
			}

			case 'GetAdaptersAddresses': {
				const pSize = readArg(cpu, 4);
				if (pSize !== 0) mem.writeU32(pSize, 0);
				returnStdcall(cpu, ERROR_NO_DATA, 5);
				return true;
			}

			case 'GetBestInterface': {
				const pIfIdx = readArg(cpu, 1);
				if (pIfIdx !== 0) mem.writeU32(pIfIdx, 1);
				returnStdcall(cpu, ERROR_SUCCESS, 2);
				return true;
			}

			case 'GetNumberOfInterfaces': {
				const pdwNumIf = readArg(cpu, 0);
				if (pdwNumIf !== 0) mem.writeU32(pdwNumIf, 1);
				returnStdcall(cpu, ERROR_SUCCESS, 1);
				return true;
			}

			case 'GetInterfaceInfo': {
				const pIfTable = readArg(cpu, 0);
				const dwOutBufLen = readArg(cpu, 1);
				if (dwOutBufLen === 0) {
					returnStdcall(cpu, 87, 2); // ERROR_INVALID_PARAMETER
					return true;
				}
				const needed = 4 + 260; // NumAdapters + 1 IP_ADAPTER_INDEX_MAP
				const avail = mem.readU32(dwOutBufLen);
				mem.writeU32(dwOutBufLen, needed);
				if (pIfTable === 0 || avail < needed) {
					returnStdcall(cpu, ERROR_INSUFFICIENT_BUFFER, 2);
					return true;
				}
				mem.zero(pIfTable, needed);
				mem.writeU32(pIfTable + 0, 1); // NumAdapters = 1
				mem.writeU32(pIfTable + 4, 1); // Adapter[0].Index = 1
				mem.writeWString(pIfTable + 8, '\\DEVICE\\TCPIP_{LIBERNT-VIRTUAL-ETH0}', 128);
				returnStdcall(cpu, ERROR_SUCCESS, 2);
				return true;
			}

			case 'GetIfEntry': {
				const pIfRow = readArg(cpu, 0);
				if (pIfRow !== 0) {
					const idx = mem.readU32(pIfRow + 512) || 1;
					this.writeMibIfRow(mem, pIfRow, idx);
				}
				returnStdcall(cpu, ERROR_SUCCESS, 1);
				return true;
			}

			case 'GetIfTable': {
				const pIfTable = readArg(cpu, 0);
				const pdwSize = readArg(cpu, 1);
				if (pdwSize === 0) {
					returnStdcall(cpu, 87, 3); // ERROR_INVALID_PARAMETER
					return true;
				}
				const needed = 4 + 860; // dwNumEntries + 1 MIB_IFROW
				const avail = mem.readU32(pdwSize);
				mem.writeU32(pdwSize, needed);
				if (pIfTable === 0 || avail < needed) {
					returnStdcall(cpu, ERROR_INSUFFICIENT_BUFFER, 3);
					return true;
				}
				mem.writeU32(pIfTable + 0, 1); // dwNumEntries
				this.writeMibIfRow(mem, pIfTable + 4, 1);
				returnStdcall(cpu, ERROR_SUCCESS, 3);
				return true;
			}

			case 'NhGetInterfaceNameFromDeviceGuid': {
				const pwszName = readArg(cpu, 1);
				const pulOutBufLen = readArg(cpu, 2);
				const name = 'Local Area Connection';
				const neededBytes = (name.length + 1) * 2;
				if (pulOutBufLen !== 0) {
					const availBytes = mem.readU32(pulOutBufLen);
					if (pwszName !== 0 && availBytes >= 2) {
						const maxChars = Math.floor(availBytes / 2);
						mem.writeWString(pwszName, name.slice(0, maxChars - 1));
					}
					mem.writeU32(pulOutBufLen, neededBytes);
				} else if (pwszName !== 0) {
					mem.writeWString(pwszName, name);
				}
				returnStdcall(cpu, ERROR_SUCCESS, 5);
				return true;
			}

			default:
				return false;
		}
	}

	// =========================================================================
	// 8d. powrprof.dll
	// =========================================================================
	private dispatchPowrprof(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		kernel: NtKernel,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'CallNtPowerInformation': {
				const level = readArg(cpu, 0);
				const pOut = readArg(cpu, 3);
				const outLen = readArg(cpu, 4);
				if (level === 11 && pOut !== 0) {
					// ProcessorInformation: 24 bytes per processor
					const cpuCount = Math.max(1, kernel.NtQuerySystemInformation().info.processorCount);
					const count = Math.min(cpuCount, Math.floor(outLen / 24));
					for (let i = 0; i < count; i++) {
						const off = pOut + i * 24;
						mem.writeU32(off + 0, i); // Number
						mem.writeU32(off + 4, 3200); // MaxMhz
						mem.writeU32(off + 8, 3200); // CurrentMhz
						mem.writeU32(off + 12, 3200); // MhzLimit
						mem.writeU32(off + 16, 1); // MaxIdleState
						mem.writeU32(off + 20, 0); // CurrentIdleState
					}
					returnStdcall(cpu, STATUS_SUCCESS, 5);
					return true;
				}
				if (pOut !== 0 && outLen > 0) mem.zero(pOut, outLen);
				returnStdcall(cpu, STATUS_SUCCESS, 5);
				return true;
			}

			default:
				return false;
		}
	}

	// =========================================================================
	// 8e. setupapi.dll
	// =========================================================================
	private dispatchSetupapi(
		fn: string,
		cpu: X86Cpu,
		_mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'SetupDiGetClassDevsA':
			case 'SetupDiGetClassDevsW': {
				const h = this.allocHandle();
				this.devInfoSets.add(h);
				returnStdcall(cpu, h, 4);
				return true;
			}

			case 'SetupDiCreateDeviceInfoList': {
				const h = this.allocHandle();
				this.devInfoSets.add(h);
				returnStdcall(cpu, h, 2);
				return true;
			}

			case 'SetupDiOpenDeviceInterfaceA':
			case 'SetupDiOpenDeviceInterfaceW': {
				returnStdcall(cpu, 0, 4);
				return true;
			}

			case 'SetupDiEnumDeviceInterfaces': {
				returnStdcall(cpu, 0, 5);
				return true;
			}

			case 'SetupDiDestroyDeviceInfoList': {
				this.devInfoSets.delete(readArg(cpu, 0) >>> 0);
				returnStdcall(cpu, 1, 1);
				return true;
			}

			default:
				return false;
		}
	}

	// =========================================================================
	// 8f. wtsapi32.dll
	// =========================================================================
	private dispatchWtsapi32(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const isWide = fn.endsWith('W');
		switch (fn) {
			case 'WTSQuerySessionInformationA':
			case 'WTSQuerySessionInformationW': {
				const infoClass = readArg(cpu, 2);
				const ppBuf = readArg(cpu, 3);
				const pBytes = readArg(cpu, 4);
				if (ppBuf === 0 || pBytes === 0) {
					returnStdcall(cpu, 0, 5);
					return true;
				}
				let data: Uint8Array;
				if (infoClass === 4) {
					// WTSSessionId
					data = new Uint8Array(4);
					new DataView(data.buffer).setUint32(0, 1, true);
				} else if (infoClass === 8) {
					// WTSConnectState (WTSActive = 0)
					data = new Uint8Array(4);
				} else {
					const text =
						infoClass === 5
							? 'user'
							: infoClass === 6
								? 'Console'
								: infoClass === 7
									? 'LIBERNT'
									: infoClass === 10
										? 'VIBEOS'
										: '';
					data = isWide ? encodeUtf16Le(text, true) : encodeAscii(text, true);
				}
				const buf = mem.heapAlloc(Math.max(4, data.length), true);
				mem.writeBytes(buf, data);
				mem.writeU32(ppBuf, buf);
				mem.writeU32(pBytes, data.length);
				returnStdcall(cpu, 1, 5);
				return true;
			}

			case 'WTSFreeMemory': {
				const ptr = readArg(cpu, 0);
				if (ptr !== 0) mem.heapFree(ptr);
				returnStdcall(cpu, 0, 1);
				return true;
			}

			default:
				return false;
		}
	}
}
