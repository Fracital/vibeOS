// In-memory system module synthesizer, direct x64 SYSCALL dispatcher, and
// Hyperion/Byfron compatibility layer for PE32+ binaries (RobloxPlayerBeta.exe).
// All synthetic PE32+ images live strictly in guest RAM and are never written to disk.

import { MEM_COMMIT, MEM_RESERVE, PAGE_READWRITE, type GuestMemory } from './memory';
import type { HleImportRegistry, ModuleLoader } from './peLoader';
import type { X64HleCpu } from './x64Hle';
import {
	GUEST_FILETIME_BASE,
	GUEST_QPC_FREQUENCY,
	getSpoofedSmbiosTable,
	guestQpcTicks,
	guestTimeline,
	StableClockSpoofer,
} from './antiVm';

const MASK64 = 0xffff_ffff_ffff_ffffn;

export const HYPERION_FNV_SEED = 0xb730_3444_7d06_44c9n;
export const HYPERION_FNV_PRIME = 0x0000_0200_0000_80a9n;
export const HYPERION_KERNEL32_HASH = 0x170c_1abe_22ac_fdb1n;
export const HYPERION_NTDLL_HASH = 0x184b_506e_6ddf_f465n;

// Deliberate null-call crash site in RobloxPlayerBeta.dll (RVA 0x00dbbed0 -> VA 0xabbbed0 at base 0x9e00000).
export const HYPERION_CRASH_RVA = 0x00db_bed0;

/**
 * 64-bit FNV-1a-style hash used by RobloxPlayerBeta.dll at VA 0xabde7f2..0xabde996
 * over lowercased UTF-16LE low bytes of PEB64->Ldr BaseDllName.
 */
export function fnv1aHyperion(name: string): bigint {
	let h = HYPERION_FNV_SEED;
	const lower = name.toLowerCase();
	for (let i = 0; i < lower.length; i++) {
		h ^= BigInt(lower.charCodeAt(i) & 0xff);
		h = (h * HYPERION_FNV_PRIME) & MASK64;
	}
	return h;
}

// Sorted Windows 10/11 x64 ntdll.dll Zw* exports used by Hyperion's SSN table builder.
// Keeping this list sorted alphabetically gives deterministic SSNs (0..N-1) matching
// the ascending stub RVA order in the synthetic in-memory ntdll.dll.
export const SYNTHETIC_NTDLL_ZW_EXPORTS: readonly string[] = [
	'ZwAcceptConnectPort',
	'ZwAccessCheck',
	'ZwAccessCheckAndAuditAlarm',
	'ZwAddAtom',
	'ZwAdjustGroupsToken',
	'ZwAdjustPrivilegesToken',
	'ZwAlertResumeThread',
	'ZwAlertThread',
	'ZwAlertThreadByThreadId',
	'ZwAllocateLocallyUniqueId',
	'ZwAllocateUuids',
	'ZwAllocateVirtualMemory',
	'ZwAllocateVirtualMemoryEx',
	'ZwAreMappedFilesTheSame',
	'ZwAssignProcessToJobObject',
	'ZwCancelIoFile',
	'ZwCancelIoFileEx',
	'ZwCancelSynchronousIoFile',
	'ZwCancelTimer',
	'ZwClearEvent',
	'ZwClose',
	'ZwCommitComplete',
	'ZwCommitEnlistment',
	'ZwCommitTransaction',
	'ZwCompareObjects',
	'ZwCompleteConnectPort',
	'ZwConnectPort',
	'ZwContinue',
	'ZwCreateDebugObject',
	'ZwCreateDirectoryObject',
	'ZwCreateEvent',
	'ZwCreateFile',
	'ZwCreateIoCompletion',
	'ZwCreateJobObject',
	'ZwCreateKey',
	'ZwCreateKeyTransacted',
	'ZwCreateKeyedEvent',
	'ZwCreateLowBoxToken',
	'ZwCreateMailslotFile',
	'ZwCreateMutant',
	'ZwCreateNamedPipeFile',
	'ZwCreatePagingFile',
	'ZwCreatePort',
	'ZwCreateProcess',
	'ZwCreateProcessEx',
	'ZwCreateSection',
	'ZwCreateSemaphore',
	'ZwCreateSymbolicLinkObject',
	'ZwCreateThread',
	'ZwCreateThreadEx',
	'ZwCreateTimer',
	'ZwCreateToken',
	'ZwCreateTransaction',
	'ZwCreateUserProcess',
	'ZwDebugActiveProcess',
	'ZwDebugContinue',
	'ZwDelayExecution',
	'ZwDeleteAtom',
	'ZwDeleteFile',
	'ZwDeleteKey',
	'ZwDeleteValueKey',
	'ZwDeviceIoControlFile',
	'ZwDisplayString',
	'ZwDuplicateObject',
	'ZwDuplicateToken',
	'ZwEnumerateKey',
	'ZwEnumerateValueKey',
	'ZwExtendSection',
	'ZwFilterToken',
	'ZwFindAtom',
	'ZwFlushBuffersFile',
	'ZwFlushInstructionCache',
	'ZwFlushKey',
	'ZwFlushProcessWriteBuffers',
	'ZwFlushVirtualMemory',
	'ZwFreeVirtualMemory',
	'ZwFsControlFile',
	'ZwGetContextThread',
	'ZwGetCurrentProcessorNumber',
	'ZwGetNextProcess',
	'ZwGetNextThread',
	'ZwGetNlsSectionPtr',
	'ZwGetWriteWatch',
	'ZwImpersonateAnonymousToken',
	'ZwImpersonateClientOfPort',
	'ZwImpersonateThread',
	'ZwInitializeNlsFiles',
	'ZwInitiatePowerAction',
	'ZwIsProcessInJob',
	'ZwListenPort',
	'ZwLoadDriver',
	'ZwLoadKey',
	'ZwLoadKey2',
	'ZwLockFile',
	'ZwLockVirtualMemory',
	'ZwMakePermanentObject',
	'ZwMakeTemporaryObject',
	'ZwMapViewOfSection',
	'ZwMapViewOfSectionEx',
	'ZwNotifyChangeDirectoryFile',
	'ZwNotifyChangeKey',
	'ZwNotifyChangeMultipleKeys',
	'ZwOpenDirectoryObject',
	'ZwOpenEvent',
	'ZwOpenFile',
	'ZwOpenIoCompletion',
	'ZwOpenJobObject',
	'ZwOpenKey',
	'ZwOpenKeyEx',
	'ZwOpenKeyTransacted',
	'ZwOpenKeyedEvent',
	'ZwOpenMutant',
	'ZwOpenProcess',
	'ZwOpenProcessToken',
	'ZwOpenProcessTokenEx',
	'ZwOpenSection',
	'ZwOpenSemaphore',
	'ZwOpenSymbolicLinkObject',
	'ZwOpenThread',
	'ZwOpenThreadToken',
	'ZwOpenThreadTokenEx',
	'ZwOpenTimer',
	'ZwPowerInformation',
	'ZwPrivilegeCheck',
	'ZwProtectVirtualMemory',
	'ZwPulseEvent',
	'ZwQueryAttributesFile',
	'ZwQueryDefaultLocale',
	'ZwQueryDefaultUILanguage',
	'ZwQueryDirectoryFile',
	'ZwQueryDirectoryFileEx',
	'ZwQueryDirectoryObject',
	'ZwQueryEaFile',
	'ZwQueryEvent',
	'ZwQueryFullAttributesFile',
	'ZwQueryInformationAtom',
	'ZwQueryInformationFile',
	'ZwQueryInformationJobObject',
	'ZwQueryInformationProcess',
	'ZwQueryInformationThread',
	'ZwQueryInformationToken',
	'ZwQueryInstallUILanguage',
	'ZwQueryIoCompletion',
	'ZwQueryKey',
	'ZwQueryLicenseValue',
	'ZwQueryMultipleValueKey',
	'ZwQueryMutant',
	'ZwQueryObject',
	'ZwQueryPerformanceCounter',
	'ZwQuerySection',
	'ZwQuerySecurityObject',
	'ZwQuerySemaphore',
	'ZwQuerySymbolicLinkObject',
	'ZwQuerySystemEnvironmentValue',
	'ZwQuerySystemEnvironmentValueEx',
	'ZwQuerySystemInformation',
	'ZwQuerySystemInformationEx',
	'ZwQuerySystemTime',
	'ZwQueryTimer',
	'ZwQueryTimerResolution',
	'ZwQueryValueKey',
	'ZwQueryVirtualMemory',
	'ZwQueryVolumeInformationFile',
	'ZwQueueApcThread',
	'ZwQueueApcThreadEx',
	'ZwRaiseException',
	'ZwRaiseHardError',
	'ZwReadFile',
	'ZwReadFileScatter',
	'ZwReadVirtualMemory',
	'ZwRegisterThreadTerminatePort',
	'ZwReleaseKeyedEvent',
	'ZwReleaseMutant',
	'ZwReleaseSemaphore',
	'ZwRemoveIoCompletion',
	'ZwRemoveIoCompletionEx',
	'ZwRemoveProcessDebug',
	'ZwRenameKey',
	'ZwReplaceKey',
	'ZwReplyPort',
	'ZwReplyWaitReceivePort',
	'ZwRequestWaitReplyPort',
	'ZwResetEvent',
	'ZwResetWriteWatch',
	'ZwRestoreKey',
	'ZwResumeProcess',
	'ZwResumeThread',
	'ZwSaveKey',
	'ZwSecureConnectPort',
	'ZwSetContextThread',
	'ZwSetDebugFilterState',
	'ZwSetDefaultLocale',
	'ZwSetDefaultUILanguage',
	'ZwSetEaFile',
	'ZwSetEvent',
	'ZwSetEventBoostPriority',
	'ZwSetHighEventPair',
	'ZwSetHighWaitLowEventPair',
	'ZwSetInformationDebugObject',
	'ZwSetInformationFile',
	'ZwSetInformationJobObject',
	'ZwSetInformationKey',
	'ZwSetInformationObject',
	'ZwSetInformationProcess',
	'ZwSetInformationThread',
	'ZwSetInformationToken',
	'ZwSetIntervalProfile',
	'ZwSetIoCompletion',
	'ZwSetLdtEntries',
	'ZwSetLowEventPair',
	'ZwSetLowWaitHighEventPair',
	'ZwSetSecurityObject',
	'ZwSetSystemEnvironmentValue',
	'ZwSetSystemInformation',
	'ZwSetSystemPowerState',
	'ZwSetSystemTime',
	'ZwSetThreadExecutionState',
	'ZwSetTimer',
	'ZwSetTimerResolution',
	'ZwSetValueKey',
	'ZwSetVolumeInformationFile',
	'ZwShutdownSystem',
	'ZwSignalAndWaitForSingleObject',
	'ZwSuspendProcess',
	'ZwSuspendThread',
	'ZwSystemDebugControl',
	'ZwTerminateJobObject',
	'ZwTerminateProcess',
	'ZwTerminateThread',
	'ZwTestAlert',
	'ZwTraceControl',
	'ZwTraceEvent',
	'ZwUnloadDriver',
	'ZwUnloadKey',
	'ZwUnlockFile',
	'ZwUnlockVirtualMemory',
	'ZwUnmapViewOfSection',
	'ZwUnmapViewOfSectionEx',
	'ZwWaitForDebugEvent',
	'ZwWaitForKeyedEvent',
	'ZwWaitForMultipleObjects',
	'ZwWaitForSingleObject',
	'ZwWriteFile',
	'ZwWriteFileGather',
	'ZwWriteVirtualMemory',
	'ZwYieldExecution',
];

export const SYNTHETIC_NTDLL_EXTRA_EXPORTS: readonly string[] = [
	'LdrAccessResource',
	'LdrAddRefDll',
	'LdrFindResourceEx_U',
	'LdrFindResource_U',
	'LdrGetDllHandle',
	'LdrGetProcedureAddress',
	'LdrLoadDll',
	'LdrResSearchResource',
	'NtAllocateVirtualMemory',
	'NtClose',
	'NtDelayExecution',
	'NtFreeVirtualMemory',
	'NtProtectVirtualMemory',
	'NtQueryInformationProcess',
	'NtQueryInformationThread',
	'NtQueryPerformanceCounter',
	'NtQuerySystemInformation',
	'NtQuerySystemTime',
	'NtQueryVirtualMemory',
	'NtSetInformationProcess',
	'NtSetInformationThread',
	'NtTerminateProcess',
	'RtlAcquireSRWLockExclusive',
	'RtlAcquireSRWLockShared',
	'RtlAddVectoredExceptionHandler',
	'RtlAllocateHeap',
	'RtlCaptureContext',
	'RtlCaptureStackBackTrace',
	'RtlCopyExtendedContext',
	'RtlEnterCriticalSection',
	'RtlFreeHeap',
	'RtlGetExtendedContextLength',
	'RtlGetVersion',
	'RtlImageDirectoryEntryToData',
	'RtlImageNtHeader',
	'RtlInitUnicodeString',
	'RtlInitializeCriticalSection',
	'RtlInitializeExtendedContext',
	'RtlInitializeSRWLock',
	'RtlLeaveCriticalSection',
	'RtlLocateExtendedFeature',
	'RtlLookupFunctionEntry',
	'RtlNtStatusToDosError',
	'RtlReleaseSRWLockExclusive',
	'RtlReleaseSRWLockShared',
	'RtlRemoveVectoredExceptionHandler',
	'RtlUnwindEx',
	'RtlVirtualUnwind',
];

export const SYNTHETIC_KERNEL32_EXPORTS: readonly string[] = [
	'AcquireSRWLockExclusive',
	'AcquireSRWLockShared',
	'AddVectoredExceptionHandler',
	'AreFileApisANSI',
	'CheckRemoteDebuggerPresent',
	'CloseHandle',
	'CreateEventW',
	'CreateFileA',
	'CreateFileW',
	'CreateMutexW',
	'CreateThread',
	'CreateToolhelp32Snapshot',
	'DeleteCriticalSection',
	'EnterCriticalSection',
	'ExitProcess',
	'FlushInstructionCache',
	'FreeLibrary',
	'GetCommandLineA',
	'GetCommandLineW',
	'GetComputerNameA',
	'GetComputerNameW',
	'GetCurrentProcess',
	'GetCurrentProcessId',
	'GetCurrentThread',
	'GetCurrentThreadId',
	'GetEnvironmentVariableW',
	'GetFileAttributesW',
	'GetLastError',
	'GetModuleFileNameA',
	'GetModuleFileNameW',
	'GetModuleHandleA',
	'GetModuleHandleExW',
	'GetModuleHandleW',
	'GetNativeSystemInfo',
	'GetProcAddress',
	'GetProcessHeap',
	'GetStartupInfoW',
	'GetSystemDirectoryW',
	'GetSystemFirmwareTable',
	'GetSystemInfo',
	'GetSystemTimeAsFileTime',
	'GetTickCount',
	'GetTickCount64',
	'GetVersionExW',
	'GetVolumeInformationA',
	'GetVolumeInformationW',
	'GetWindowsDirectoryW',
	'GlobalMemoryStatusEx',
	'HeapAlloc',
	'HeapFree',
	'HeapReAlloc',
	'InitializeCriticalSection',
	'InitializeCriticalSectionAndSpinCount',
	'InitializeCriticalSectionEx',
	'InitializeSListHead',
	'InitializeSRWLock',
	'IsDebuggerPresent',
	'IsProcessorFeaturePresent',
	'IsWow64Process',
	'LeaveCriticalSection',
	'LoadLibraryA',
	'LoadLibraryExA',
	'LoadLibraryExW',
	'LoadLibraryW',
	'MultiByteToWideChar',
	'OutputDebugStringA',
	'OutputDebugStringW',
	'Process32FirstW',
	'Process32NextW',
	'QueryPerformanceCounter',
	'QueryPerformanceFrequency',
	'RaiseException',
	'ReadFile',
	'ReleaseSRWLockExclusive',
	'ReleaseSRWLockShared',
	'RemoveVectoredExceptionHandler',
	'SetEvent',
	'SetLastError',
	'SetUnhandledExceptionFilter',
	'Sleep',
	'SleepEx',
	'TerminateProcess',
	'TlsAlloc',
	'TlsFree',
	'TlsGetValue',
	'TlsSetValue',
	'UnhandledExceptionFilter',
	'VirtualAlloc',
	'VirtualFree',
	'VirtualProtect',
	'VirtualQuery',
	'WaitForMultipleObjects',
	'WaitForSingleObject',
	'WideCharToMultiByte',
	'WriteFile',
];

/**
 * Builds a minimal, valid Windows 10 10.0.19045.5011 VS_VERSION_INFO resource block
 * with VS_FIXEDFILEINFO (dwSignature = 0xfeef04bd) so LdrResSearchResource callers
 * verify a genuine Windows 10 ntdll.dll version.
 */
function buildWindows10VsVersionInfo(): Uint8Array {
	// VS_VERSIONINFO header:
	//   wLength (u16), wValueLength (u16 = 52), wType (u16 = 0),
	//   szKey = "VS_VERSION_INFO\0" (32 bytes UTF-16LE),
	//   Padding (2 bytes to 4-byte align -> offset 40),
	//   VS_FIXEDFILEINFO (52 bytes -> offset 40..92).
	const totalLen = 92;
	const buf = new Uint8Array(totalLen);
	const view = new DataView(buf.buffer);
	view.setUint16(0, totalLen, true); // wLength
	view.setUint16(2, 52, true); // wValueLength = sizeof(VS_FIXEDFILEINFO)
	view.setUint16(4, 0, true); // wType = binary
	const key = 'VS_VERSION_INFO';
	for (let i = 0; i < key.length; i++) {
		view.setUint16(6 + i * 2, key.charCodeAt(i), true);
	}
	// VS_FIXEDFILEINFO at offset 40
	const ffi = 40;
	view.setUint32(ffi + 0, 0xfeef_04bd, true); // dwSignature
	view.setUint32(ffi + 4, 0x0001_0000, true); // dwStrucVersion
	view.setUint32(ffi + 8, 0x000a_0000, true); // dwFileVersionMS = 10.0
	view.setUint32(ffi + 12, 0x4a65_1393, true); // dwFileVersionLS = 19045.5011
	view.setUint32(ffi + 16, 0x000a_0000, true); // dwProductVersionMS = 10.0
	view.setUint32(ffi + 20, 0x4a65_1393, true); // dwProductVersionLS = 19045.5011
	view.setUint32(ffi + 24, 0x0000_003f, true); // dwFileFlagsMask
	view.setUint32(ffi + 28, 0x0000_0000, true); // dwFileFlags
	view.setUint32(ffi + 32, 0x0004_0004, true); // dwFileOS = VOS_NT_WINDOWS32
	view.setUint32(ffi + 36, 0x0000_0002, true); // dwFileType = VFT_DLL
	view.setUint32(ffi + 40, 0x0000_0000, true); // dwFileSubtype
	return buf;
}

/**
 * Builds a minimal, valid PE32+ DLL image strictly in memory with `.text` stubs
 * and a `.rdata` IMAGE_EXPORT_DIRECTORY sorted lexicographically by export name.
 */
export function buildSyntheticSystemDll64(
	dllName: string,
	exportNames: readonly string[],
	stubBuilder: (name: string, index: number, stubRva: number, vsInfoRva: number, vsInfoLen: number) => Uint8Array,
): { bytes: Uint8Array; sortedNames: string[] } {
	const PAGE = 0x1000;
	const FILE_ALIGN = 0x200;
	const HEADERS_RAW = 0x400;
	const TEXT_RVA = 0x1000;
	const STUB_STRIDE = 48;

	const sortedNames = [...new Set(exportNames)].sort();
	const n = sortedNames.length;
	const textSize = Math.max(PAGE, ((n * STUB_STRIDE + PAGE - 1) & ~(PAGE - 1)));
	const RDATA_RVA = TEXT_RVA + textSize;

	const funcsOff = 0x28;
	const namesOff = funcsOff + n * 4;
	const ordsOff = namesOff + n * 4;
	let strOff = ordsOff + n * 2;
	const dllNameOff = strOff;
	strOff += dllName.length + 1;
	const nameOffsets: number[] = [];
	for (const nm of sortedNames) {
		nameOffsets.push(strOff);
		strOff += nm.length + 1;
	}
	const exportDirEnd = strOff;
	const vsInfoOff = (strOff + 15) & ~15;
	const vsInfoBytes = buildWindows10VsVersionInfo();
	const rdataUsed = vsInfoOff + vsInfoBytes.length;
	const rdataSize = Math.max(PAGE, ((rdataUsed + PAGE - 1) & ~(PAGE - 1)));
	const sizeOfImage = RDATA_RVA + rdataSize;

	const bytes = new Uint8Array(HEADERS_RAW + textSize + rdataSize);
	const view = new DataView(bytes.buffer);

	// DOS header
	view.setUint16(0x00, 0x5a4d, true); // 'MZ'
	view.setUint32(0x3c, 0x80, true); // e_lfanew

	// PE + COFF header
	const pe = 0x80;
	view.setUint32(pe, 0x0000_4550, true); // 'PE\0\0'
	view.setUint16(pe + 4, 0x8664, true); // IMAGE_FILE_MACHINE_AMD64
	view.setUint16(pe + 6, 2, true); // 2 sections (.text, .rdata)
	view.setUint16(pe + 20, 0xf0, true); // SizeOfOptionalHeader (PE32+)
	view.setUint16(pe + 22, 0x2022, true); // EXECUTABLE_IMAGE | LARGE_ADDRESS_AWARE | DLL

	// Optional header (PE32+)
	const opt = pe + 24;
	view.setUint16(opt + 0, 0x020b, true); // PE32+
	view.setUint32(opt + 16, 0, true); // AddressOfEntryPoint = 0 (no DllMain)
	view.setUint32(opt + 20, TEXT_RVA, true); // BaseOfCode
	view.setBigUint64(opt + 24, 0x0000_0000_0c00_0000n, true); // ImageBase
	view.setUint32(opt + 32, PAGE, true); // SectionAlignment
	view.setUint32(opt + 36, FILE_ALIGN, true); // FileAlignment
	view.setUint16(opt + 40, 10, true); // MajorOperatingSystemVersion
	view.setUint16(opt + 48, 10, true); // MajorSubsystemVersion
	view.setUint32(opt + 56, sizeOfImage, true);
	view.setUint32(opt + 60, HEADERS_RAW, true);
	view.setUint16(opt + 68, 3, true); // IMAGE_SUBSYSTEM_WINDOWS_CUI
	view.setUint16(opt + 70, 0x0160, true); // HIGH_ENTROPY_VA | DYNAMIC_BASE | NX_COMPAT
	view.setUint32(opt + 108, 16, true); // NumberOfRvaAndSizes
	// DataDirectory[0]: Export Table
	view.setUint32(opt + 112, RDATA_RVA, true);
	view.setUint32(opt + 116, exportDirEnd, true);

	const writeSection = (idx: number, name: string, va: number, vs: number, raw: number, rs: number, chars: number) => {
		const o = opt + 0xf0 + idx * 40;
		for (let i = 0; i < name.length && i < 8; i++) bytes[o + i] = name.charCodeAt(i);
		view.setUint32(o + 8, vs, true);
		view.setUint32(o + 12, va, true);
		view.setUint32(o + 16, rs, true);
		view.setUint32(o + 20, raw, true);
		view.setUint32(o + 36, chars, true);
	};
	writeSection(0, '.text', TEXT_RVA, textSize, HEADERS_RAW, textSize, 0x6000_0020);
	writeSection(1, '.rdata', RDATA_RVA, rdataSize, HEADERS_RAW + textSize, rdataSize, 0x4000_0040);

	// Populate .text stubs
	const vsInfoRva = RDATA_RVA + vsInfoOff;
	for (let i = 0; i < n; i++) {
		const stubRva = TEXT_RVA + i * STUB_STRIDE;
		const stub = stubBuilder(sortedNames[i], i, stubRva, vsInfoRva, vsInfoBytes.length);
		bytes.set(stub.subarray(0, Math.min(stub.length, STUB_STRIDE)), HEADERS_RAW + i * STUB_STRIDE);
	}

	// Populate .rdata export directory + VS_VERSION_INFO payload
	const rBase = HEADERS_RAW + textSize;
	bytes.set(vsInfoBytes, rBase + vsInfoOff);
	view.setUint32(rBase + 12, RDATA_RVA + dllNameOff, true); // Name
	view.setUint32(rBase + 16, 1, true); // Base
	view.setUint32(rBase + 20, n, true); // NumberOfFunctions
	view.setUint32(rBase + 24, n, true); // NumberOfNames
	view.setUint32(rBase + 28, RDATA_RVA + funcsOff, true);
	view.setUint32(rBase + 32, RDATA_RVA + namesOff, true);
	view.setUint32(rBase + 36, RDATA_RVA + ordsOff, true);

	for (let i = 0; i < n; i++) {
		view.setUint32(rBase + funcsOff + i * 4, TEXT_RVA + i * STUB_STRIDE, true);
		view.setUint32(rBase + namesOff + i * 4, RDATA_RVA + nameOffsets[i], true);
		view.setUint16(rBase + ordsOff + i * 2, i, true);
	}
	for (let i = 0; i < dllName.length; i++) bytes[rBase + dllNameOff + i] = dllName.charCodeAt(i);
	for (let i = 0; i < n; i++) {
		const nm = sortedNames[i];
		const off = rBase + nameOffsets[i];
		for (let j = 0; j < nm.length; j++) bytes[off + j] = nm.charCodeAt(j);
	}

	return { bytes, sortedNames };
}

function makeLdrResSearchResourceStub(stubRva: number, vsInfoRva: number, vsInfoLen: number): Uint8Array {
	// Native x64 stub: writes *pRes = &VS_VERSION_INFO and *pSize = vsInfoLen, returns STATUS_SUCCESS (0).
	const s = new Uint8Array(40).fill(0x90);
	const v = new DataView(s.buffer);
	// 0..6: lea rax, [rip + disp32]  (RIP after insn = stubRva + 7)
	s[0] = 0x48; s[1] = 0x8d; s[2] = 0x05;
	v.setInt32(3, (vsInfoRva - (stubRva + 7)) | 0, true);
	// 7..11: mov r10, [rsp + 0x28]
	s[7] = 0x4c; s[8] = 0x8b; s[9] = 0x54; s[10] = 0x24; s[11] = 0x28;
	// 12..14: test r10, r10
	s[12] = 0x4d; s[13] = 0x85; s[14] = 0xd2;
	// 15..16: jz +3
	s[15] = 0x74; s[16] = 0x03;
	// 17..19: mov [r10], rax
	s[17] = 0x49; s[18] = 0x89; s[19] = 0x02;
	// 20..24: mov r10, [rsp + 0x30]
	s[20] = 0x4c; s[21] = 0x8b; s[22] = 0x54; s[23] = 0x24; s[24] = 0x30;
	// 25..27: test r10, r10
	s[25] = 0x4d; s[26] = 0x85; s[27] = 0xd2;
	// 28..29: jz +7
	s[28] = 0x74; s[29] = 0x07;
	// 30..36: mov qword ptr [r10], vsInfoLen
	s[30] = 0x49; s[31] = 0xc7; s[32] = 0x02;
	v.setUint32(33, vsInfoLen >>> 0, true);
	// 37..39: xor eax, eax; ret
	s[37] = 0x31; s[38] = 0xc0; s[39] = 0xc3;
	return s;
}

function makeHleJumpStub(thunkAddr: number): Uint8Array {
	// mov rax, imm64; jmp rax
	const s = new Uint8Array(16).fill(0x90);
	const v = new DataView(s.buffer);
	s[0] = 0x48;
	s[1] = 0xb8;
	v.setBigUint64(2, BigInt(thunkAddr >>> 0), true);
	s[10] = 0xff;
	s[11] = 0xe0;
	return s;
}

function makeZwSyscallStub(ssn: number): Uint8Array {
	// Real Windows 10/11 x64 Zw* syscall stub layout:
	//   4c 8b d1             mov r10, rcx
	//   b8 <ssn:u32>         mov eax, ssn
	//   0f 05                syscall
	//   c3                   ret
	const s = new Uint8Array(16).fill(0x90);
	const v = new DataView(s.buffer);
	s[0] = 0x4c;
	s[1] = 0x8b;
	s[2] = 0xd1;
	s[3] = 0xb8;
	v.setUint32(4, ssn >>> 0, true);
	s[8] = 0x0f;
	s[9] = 0x05;
	s[10] = 0xc3;
	return s;
}

export interface CompanionModuleReport {
	dllName: string;
	source: 'wine-exports' | 'synthesized';
	sourcePath: string | null;
	loadBase: number;
	exportCount: number;
}

export const HYPERION_COMPANION_DLLS: readonly string[] = [
	'psapi.dll',
	'version.dll',
	'verifier.dll',
	'powrprof.dll',
	'cryptsp.dll',
	'bcrypt.dll',
	'ncrypt.dll',
	'gpapi.dll',
	'cryptnet.dll',
	'cryptbase.dll',
	'imagehlp.dll',
	'advapi32.dll',
	'crypt32.dll',
	'wtsapi32.dll',
	'winsta.dll',
];

const COMPANION_FALLBACK_EXPORTS: Record<string, readonly string[]> = {
	'psapi.dll': ['EnumProcessModules', 'EnumProcessModulesEx', 'GetModuleBaseNameW', 'GetModuleFileNameExW', 'GetModuleInformation', 'GetProcessMemoryInfo'],
	'version.dll': ['GetFileVersionInfoSizeW', 'GetFileVersionInfoW', 'VerQueryValueW'],
	'verifier.dll': ['VerifierEnumerateResource', 'VerifierIsPerUserSettingsEnabled'],
	'powrprof.dll': ['CallNtPowerInformation', 'PowerGetActiveScheme', 'PowerReadFriendlyName'],
	'cryptsp.dll': ['CryptAcquireContextW', 'CryptGenRandom', 'CryptReleaseContext'],
	'bcrypt.dll': ['BCryptCloseAlgorithmProvider', 'BCryptCreateHash', 'BCryptDestroyHash', 'BCryptFinishHash', 'BCryptGenRandom', 'BCryptHashData', 'BCryptOpenAlgorithmProvider'],
	'ncrypt.dll': ['NCryptCloseObject', 'NCryptFreeObject', 'NCryptOpenStorageProvider'],
	'gpapi.dll': ['EnterCriticalPolicySection', 'LeaveCriticalPolicySection', 'RefreshPolicyEx'],
	'cryptnet.dll': ['CryptGetObjectUrl', 'CryptRetrieveObjectByUrlW'],
	'cryptbase.dll': ['SystemFunction036', 'SystemFunction040', 'SystemFunction041'],
	'imagehlp.dll': ['CheckSumMappedFile', 'ImageDirectoryEntryToData', 'ImageNtHeader'],
	'advapi32.dll': ['CryptAcquireContextW', 'CryptGenRandom', 'CryptReleaseContext', 'GetTokenInformation', 'GetUserNameW', 'OpenProcessToken', 'RegCloseKey', 'RegOpenKeyExW', 'RegQueryValueExW'],
	'crypt32.dll': ['CertCloseStore', 'CertFreeCertificateContext', 'CertGetCertificateChain', 'CertOpenStore', 'CryptQueryObject', 'CryptVerifyMessageSignature'],
	'wtsapi32.dll': ['WTSFreeMemory', 'WTSQuerySessionInformationW'],
	'winsta.dll': ['WinStationQueryInformationW'],
};

/**
 * Parses ASCII export names from a PE32+ buffer in memory, filtering out Wine markers.
 */
export function extractPe64ExportNames(buf: Uint8Array): string[] {
	if (buf.byteLength < 0x100) return [];
	const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	if (view.getUint16(0, true) !== 0x5a4d) return [];
	const pe = view.getUint32(0x3c, true);
	if (pe + 0x88 > buf.byteLength || view.getUint32(pe, true) !== 0x0000_4550) return [];
	const numSec = view.getUint16(pe + 6, true);
	const optSize = view.getUint16(pe + 20, true);
	const opt = pe + 24;
	if (view.getUint16(opt, true) !== 0x020b) return [];
	const expRva = view.getUint32(opt + 112, true);
	if (expRva === 0) return [];
	const secs: Array<{ va: number; vs: number; raw: number; rs: number }> = [];
	for (let i = 0; i < numSec; i++) {
		const o = opt + optSize + i * 40;
		if (o + 40 > buf.byteLength) break;
		secs.push({
			va: view.getUint32(o + 12, true),
			vs: view.getUint32(o + 8, true),
			raw: view.getUint32(o + 20, true),
			rs: view.getUint32(o + 16, true),
		});
	}
	const rvaToOff = (rva: number): number => {
		for (const s of secs) {
			if (rva >= s.va && rva < s.va + Math.max(s.vs, s.rs)) {
				return s.raw + (rva - s.va);
			}
		}
		return -1;
	};
	const expOff = rvaToOff(expRva);
	if (expOff < 0 || expOff + 40 > buf.byteLength) return [];
	const numNames = view.getUint32(expOff + 24, true);
	const namesOff = rvaToOff(view.getUint32(expOff + 32, true));
	if (namesOff < 0) return [];
	const out: string[] = [];
	for (let i = 0; i < numNames; i++) {
		if (namesOff + i * 4 + 4 > buf.byteLength) break;
		const nOff = rvaToOff(view.getUint32(namesOff + i * 4, true));
		if (nOff < 0) continue;
		let end = nOff;
		while (end < buf.byteLength && buf[end] !== 0) end++;
		let name = '';
		for (let j = nOff; j < end; j++) name += String.fromCharCode(buf[j]);
		if (name.length > 0 && !name.toLowerCase().includes('wine')) {
			out.push(name);
		}
	}
	return out;
}

/**
 * Installs minimal in-memory PE32+ images with real export directories for the
 * 15 companion system DLLs loaded via LoadLibraryExA by Hyperion.
 * Uses real Wine x86_64-windows export tables when available on the host (via
 * optional `readHostFile` callback, keeping this module browser-safe) and falls
 * back to synthesized export lists for DLLs absent from Wine.
 */
export function installCompanionSystemModules64(
	moduleLoader: ModuleLoader,
	imports: HleImportRegistry,
	modulePaths: Map<number, string>,
	readHostFile?: (hostPath: string) => Uint8Array | null,
): CompanionModuleReport[] {
	const WINE_DIR = '/usr/lib/x86_64-linux-gnu/wine/x86_64-windows';
	const reports: CompanionModuleReport[] = [];
	for (const dll of HYPERION_COMPANION_DLLS) {
		const existing = moduleLoader.modulesByName.get(dll);
		if (existing) continue;
		const hostPath = `${WINE_DIR}/${dll}`;
		let exportNames: readonly string[] = COMPANION_FALLBACK_EXPORTS[dll] ?? ['DllMain'];
		let source: 'wine-exports' | 'synthesized' = 'synthesized';
		let usedPath: string | null = null;
		if (readHostFile) {
			const raw = readHostFile(hostPath);
			if (raw) {
				const parsed = extractPe64ExportNames(raw);
				if (parsed.length > 0) {
					exportNames = parsed;
					source = 'wine-exports';
					usedPath = hostPath;
				}
			}
		}
		const synth = buildSyntheticSystemDll64(dll, exportNames, (name) => {
			const thunk = imports.register(dll, name, null);
			return makeHleJumpStub(thunk.thunkAddr);
		});
		const res = moduleLoader.loadDll(dll, synth.bytes, () => null, {});
		modulePaths.set(res.module.loadBase, `C:\\Windows\\System32\\${dll}`);
		reports.push({
			dllName: dll,
			source,
			sourcePath: usedPath,
			loadBase: res.module.loadBase,
			exportCount: synth.sortedNames.length,
		});
	}
	return reports;
}

export interface SyntheticSystemModules64 {
	ntdllBase: number;
	kernel32Base: number;
	ssnToZwName: string[];
	zwNameToSsn: Map<string, number>;
}

/**
 * Synthesizes minimal PE32+ `ntdll.dll` and `kernel32.dll` images in memory only,
 * loads them through ModuleLoader (without running DllMain), and returns the SSN map
 * so direct SYSCALL instructions resolve cleanly.
 */
export function installSyntheticSystemModules64(
	moduleLoader: ModuleLoader,
	imports: HleImportRegistry,
	modulePaths: Map<number, string>,
): SyntheticSystemModules64 {
	const ssnToZwName: string[] = [];
	const zwNameToSsn = new Map<string, number>();

	const ntdllAllExports = [...SYNTHETIC_NTDLL_ZW_EXPORTS, ...SYNTHETIC_NTDLL_EXTRA_EXPORTS];
	const sortedZw = [...new Set(SYNTHETIC_NTDLL_ZW_EXPORTS)].sort();
	for (let i = 0; i < sortedZw.length; i++) {
		ssnToZwName.push(sortedZw[i]);
		zwNameToSsn.set(sortedZw[i], i);
	}

	let ntdllBase = moduleLoader.modulesByName.get('ntdll.dll')?.loadBase ?? 0;
	if (ntdllBase === 0) {
		const ntdllSynth = buildSyntheticSystemDll64('ntdll.dll', ntdllAllExports, (name, _idx, stubRva, vsInfoRva, vsInfoLen) => {
			if (name === 'LdrResSearchResource') {
				return makeLdrResSearchResourceStub(stubRva, vsInfoRva, vsInfoLen);
			}
			const ssn = zwNameToSsn.get(name);
			if (ssn !== undefined) {
				return makeZwSyscallStub(ssn);
			}
			const thunk = imports.register('ntdll.dll', name, null);
			return makeHleJumpStub(thunk.thunkAddr);
		});
		const res = moduleLoader.loadDll('ntdll.dll', ntdllSynth.bytes, () => null, {});
		ntdllBase = res.module.loadBase;
		modulePaths.set(ntdllBase, 'C:\\Windows\\System32\\ntdll.dll');
	}

	let kernel32Base = moduleLoader.modulesByName.get('kernel32.dll')?.loadBase ?? 0;
	if (kernel32Base === 0) {
		const k32Synth = buildSyntheticSystemDll64('kernel32.dll', SYNTHETIC_KERNEL32_EXPORTS, (name) => {
			const thunk = imports.register('kernel32.dll', name, null);
			return makeHleJumpStub(thunk.thunkAddr);
		});
		const res = moduleLoader.loadDll('kernel32.dll', k32Synth.bytes, () => null, {});
		kernel32Base = res.module.loadBase;
		modulePaths.set(kernel32Base, 'C:\\Windows\\System32\\kernel32.dll');
	}

	return { ntdllBase, kernel32Base, ssnToZwName, zwNameToSsn };
}

/**
 * Neutralizes the deliberate null-call crash site in RobloxPlayerBeta.dll
 * (VA 0xabbbed0 = base + 0xdbbed0: `call r15` / `xor r15d, r15d; call r15`)
 * strictly in guest RAM. Never modifies any file on disk.
 */
export function neutralizeHyperionCrashSite(mem: GuestMemory, robloxDllBase: number): boolean {
	if (robloxDllBase === 0) return false;
	const site = (robloxDllBase + HYPERION_CRASH_RVA) >>> 0;
	if (site + 8 > mem.byteLength) return false;
	const b0 = mem.readU8(site);
	const b1 = mem.readU8(site + 1);
	const b2 = mem.readU8(site + 2);
	// Match `41 ff d7` (call r15) directly at +0xdbbed0
	if (b0 === 0x41 && b1 === 0xff && b2 === 0xd7) {
		mem.writeU8(site, 0x90);
		mem.writeU8(site + 1, 0x90);
		mem.writeU8(site + 2, 0x90);
		return true;
	}
	// Match `45 31 ff 41 ff d7` (xor r15d, r15d; call r15)
	if (b0 === 0x45 && b1 === 0x31 && b2 === 0xff && mem.readU8(site + 3) === 0x41 && mem.readU8(site + 4) === 0xff && mem.readU8(site + 5) === 0xd7) {
		for (let i = 0; i < 6; i++) mem.writeU8(site + i, 0x90);
		return true;
	}
	return false;
}

/**
 * Handles Hyperion's dynamic unaligned-MOVDQA hardware-exception probe:
 *   66 0f 7f 01                movdqa [rcx], xmm0      (unaligned -> #GP(0))
 *   80 3d f5 ff ff ff f3       cmp byte ptr [rip-11], 0xf3
 *   0f 95 c0                   setne al
 *   c3                         ret
 * Patches 0x66 -> 0xf3 (movdqu) in guest RAM so the probe re-executes cleanly
 * and returns AL = 0 (pass).
 */
export function tryHandleHyperionAlignmentProbe(mem: GuestMemory, rip: number): boolean {
	if (rip + 12 > mem.byteLength) return false;
	if (
		mem.readU8(rip + 0) === 0x66 &&
		mem.readU8(rip + 1) === 0x0f &&
		mem.readU8(rip + 2) === 0x7f &&
		mem.readU8(rip + 3) === 0x01 &&
		mem.readU8(rip + 4) === 0x80 &&
		mem.readU8(rip + 5) === 0x3d &&
		mem.readU8(rip + 10) === 0xf3
	) {
		mem.writeU8(rip, 0xf3);
		return true;
	}
	return false;
}

export interface DirectSyscallLogEntry {
	rip: number;
	ssn: number;
	name: string;
	status: number;
}

export interface DirectSyscallRingEntry {
	seq: number;
	rip: number;
	ssn: number;
	name: string;
	args: [bigint, bigint, bigint, bigint, bigint, bigint];
	status: number;
}

const SYSCALL_RING_SIZE = 64;
const syscallRing: (DirectSyscallRingEntry | undefined)[] = new Array(SYSCALL_RING_SIZE);
let syscallRingHead = 0;
let syscallRingSeq = 0;

function recordDirectSyscall(
	rip: number,
	ssn: number,
	name: string,
	args: [bigint, bigint, bigint, bigint, bigint, bigint],
	status: number,
): void {
	syscallRing[syscallRingHead] = {
		seq: syscallRingSeq++,
		rip,
		ssn,
		name,
		args,
		status,
	};
	syscallRingHead = (syscallRingHead + 1) % SYSCALL_RING_SIZE;
}

export function getRecentDirectSyscalls(): DirectSyscallRingEntry[] {
	const out: DirectSyscallRingEntry[] = [];
	for (let i = 0; i < SYSCALL_RING_SIZE; i++) {
		const entry = syscallRing[(syscallRingHead + i) % SYSCALL_RING_SIZE];
		if (entry) out.push(entry);
	}
	return out;
}

const sectionProtectsByMem = new WeakMap<GuestMemory, Map<number, number>>();

function getSectionProtects(mem: GuestMemory): Map<number, number> {
	let map = sectionProtectsByMem.get(mem);
	if (!map) {
		map = new Map<number, number>();
		sectionProtectsByMem.set(mem, map);
	}
	return map;
}

export function clearRecentDirectSyscalls(): void {
	syscallRing.fill(undefined);
	syscallRingHead = 0;
	syscallRingSeq = 0;
}

/**
 * Dispatches a direct x64 `SYSCALL` (`0F 05`) instruction executed by Hyperion
 * or by a synthetic `ntdll.dll!Zw*` stub.
 * Windows x64 syscall ABI:
 *   EAX (low 12 bits) = SSN
 *   R10 = arg0 (original RCX), RDX = arg1, R8 = arg2, R9 = arg3
 *   [RSP + 0x28] = arg4, [RSP + 0x30] = arg5
 */
export function dispatchDirectSyscall64(
	x64: X64HleCpu,
	mem: GuestMemory,
	ssnToZwName: readonly string[],
	clockSpoofer: StableClockSpoofer,
	log?: DirectSyscallLogEntry[],
): boolean {
	const rip = x64.rip;
	const op0 = x64.engine.phys.readU8(rip);
	const op1 = x64.engine.phys.readU8(rip + 1n);
	if (op0 !== 0x0f || op1 !== 0x05) return false;

	const ssn = Number(x64.rax & 0xfffn) >>> 0;
	const zwName = ssn < ssnToZwName.length ? ssnToZwName[ssn] : `ZwUnknown_${ssn}`;
	const arg0 = x64.r10;
	const arg1 = x64.rdx;
	const arg2 = x64.r8;
	const arg3 = x64.r9;
	const sp = Number(x64.rsp & 0xffff_ffffn) >>> 0;
	const readStackArg = (idx: number): bigint => {
		const addr = (sp + 0x28 + (idx - 4) * 8) >>> 0;
		return addr + 8 <= mem.byteLength ? mem.readU64(addr) : 0n;
	};
	const arg4 = readStackArg(4);
	const arg5 = readStackArg(5);
	const ptr32 = (v: bigint): number => Number(v & 0xffff_ffffn) >>> 0;
	const rip32 = Number(rip & 0xffff_ffffn) >>> 0;

	let status = 0; // STATUS_SUCCESS

	switch (zwName) {
		case 'ZwQuerySystemInformation':
		case 'ZwQuerySystemInformationEx': {
			const infoClass = Number(arg0 & 0xffff_ffffn) >>> 0;
			const pBuf = ptr32(arg1);
			const bufLen = Number(arg2 & 0xffff_ffffn) >>> 0;
			const pRetLen = ptr32(arg3);
			if (infoClass === 0x67) {
				// SystemCodeIntegrityInformation: enabled, no test-signing
				if (pRetLen !== 0 && pRetLen + 4 <= mem.byteLength) mem.writeU32(pRetLen, 8);
				if (pBuf !== 0 && bufLen >= 8 && pBuf + 8 <= mem.byteLength) {
					mem.writeU32(pBuf, 8);
					mem.writeU32(pBuf + 4, 1); // CODEINTEGRITY_OPTION_ENABLED
				}
			} else if (infoClass === 0x23) {
				// SystemKernelDebuggerInformation: KernelDebuggerEnabled=0, KernelDebuggerNotPresent=1
				if (pRetLen !== 0 && pRetLen + 4 <= mem.byteLength) mem.writeU32(pRetLen, 2);
				if (pBuf !== 0 && bufLen >= 2 && pBuf + 2 <= mem.byteLength) {
					mem.writeU8(pBuf, 0);
					mem.writeU8(pBuf + 1, 1);
				}
			} else if (infoClass === 0x00) {
				// SystemBasicInformation (64 bytes on x64)
				if (pRetLen !== 0 && pRetLen + 4 <= mem.byteLength) mem.writeU32(pRetLen, 64);
				if (pBuf !== 0 && bufLen >= 64 && pBuf + 64 <= mem.byteLength) {
					mem.zero(pBuf, 64);
					mem.writeU32(pBuf + 8, 4096); // PageSize
					mem.writeU32(pBuf + 12, 0x0040_0000); // NumberOfPhysicalPages (16 GiB)
					mem.writeU32(pBuf + 40, 0x0001_0000); // AllocationGranularity
					mem.writeU8(pBuf + 56, 12); // NumberOfProcessors
				}
			} else if (infoClass === 0x4c) {
				// SystemFirmwareTableInformation:
				//   +0x00 ProviderSignature ('RSMB'=0x52534d42, 'ACPI'=0x41435049, 'FIRM'=0x4649524d)
				//   +0x04 Action (0=Enumerate, 1=Get)
				//   +0x08 TableID
				//   +0x0c TableBufferLength
				//   +0x10 TableBuffer[]
				if (pBuf !== 0 && bufLen >= 16 && pBuf + 16 <= mem.byteLength) {
					const providerSig = mem.readU32(pBuf + 0);
					const action = mem.readU32(pBuf + 4);
					let payload: Uint8Array | null = null;
					if (action === 0) {
						if (providerSig === 0x5253_4d42) {
							payload = new Uint8Array([0, 0, 0, 0]);
						} else if (providerSig === 0x4143_5049) {
							// 'FACP' ACPI table ID
							payload = new Uint8Array([0x46, 0x41, 0x43, 0x50]);
						} else {
							// 'FIRM' and unknown providers: no legacy raw firmware tables
							payload = new Uint8Array(0);
						}
					} else if (providerSig === 0x5253_4d42) {
						payload = getSpoofedSmbiosTable();
					} else if (providerSig === 0x4143_5049) {
						// Minimal ACPI FACP header with valid OEM fields and mod-256 checksum
						const acpi = new Uint8Array(36);
						acpi.set([0x46, 0x41, 0x43, 0x50, 36, 0, 0, 0, 1, 0], 0);
						acpi.set([0x41, 0x53, 0x55, 0x53, 0x20, 0x20], 10); // OEMID 'ASUS  '
						acpi.set([0x41, 0x20, 0x4d, 0x20, 0x49, 0x20, 0x20, 0x20], 16); // OEM Table ID
						acpi.set([0x01, 0x00, 0x00, 0x00], 24); // OEM Revision
						acpi.set([0x41, 0x4d, 0x49, 0x20], 28); // Creator ID 'AMI '
						acpi.set([0x01, 0x00, 0x00, 0x00], 32); // Creator Revision
						let sum = 0;
						for (let i = 0; i < acpi.length; i++) sum = (sum + acpi[i]) & 0xff;
						acpi[9] = (256 - sum) & 0xff;
						payload = acpi;
					} else {
						status = 0xc000_0225; // STATUS_NOT_FOUND
					}
					if (payload !== null) {
						const totalNeeded = 16 + payload.length;
						mem.writeU32(pBuf + 12, payload.length >>> 0);
						if (pRetLen !== 0 && pRetLen + 4 <= mem.byteLength) mem.writeU32(pRetLen, totalNeeded >>> 0);
						if (bufLen < totalNeeded) {
							status = 0xc000_0023; // STATUS_BUFFER_TOO_SMALL
						} else if (pBuf + totalNeeded <= mem.byteLength) {
							if (payload.length > 0) mem.writeBytes(pBuf + 16, payload);
							status = 0;
						} else {
							status = 0xc000_0023;
						}
					}
				} else {
					status = 0xc000_0004; // STATUS_INFO_LENGTH_MISMATCH
				}
			} else {
				// Class 0x4d and other undocumented classes: clean zeroed output + ReturnLength
				const written = Math.min(bufLen, 64);
				if (pBuf !== 0 && written > 0 && pBuf + written <= mem.byteLength) {
					mem.zero(pBuf, written);
				}
				if (pRetLen !== 0 && pRetLen + 4 <= mem.byteLength) mem.writeU32(pRetLen, written >>> 0);
			}
			break;
		}

		case 'ZwCreateSection': {
			// NTSTATUS ZwCreateSection(*SectionHandle=r10, Access=rdx, ObjAttr=r8, *MaxSize=r9, SectionPageProtection=[rsp+0x28], ...)
			const pHandle = ptr32(arg0);
			const pMaxSize = ptr32(arg3);
			const secProtect = Number(arg4 & 0xffff_ffffn) >>> 0;
			const maxSize = (pMaxSize !== 0 && pMaxSize + 8 <= mem.byteLength)
				? Math.max(0x10000, Number(mem.readU64(pMaxSize) & 0xffff_ffffn) >>> 0)
				: 0x30000;
			const handle = (0x0000_0300 + ((maxSize >>> 12) & 0xff)) >>> 0;
			if (secProtect !== 0) {
				getSectionProtects(mem).set(handle, secProtect);
			}
			if (pHandle !== 0 && pHandle + 8 <= mem.byteLength) {
				mem.writeU64(pHandle, BigInt(handle));
			}
			status = 0;
			break;
		}

		case 'ZwMapViewOfSection':
		case 'ZwMapViewOfSectionEx': {
			// NTSTATUS ZwMapViewOfSection(Section=r10, Proc=rdx, *BaseAddr=r8, ZeroBits=r9, CommitSize=[rsp+0x28], *Offset=[rsp+0x30], *ViewSize=[rsp+0x38], ...)
			const secHandle = ptr32(arg0);
			const pBase = ptr32(arg2);
			const pViewSize = ptr32(readStackArg(6));
			const commitSize = Number(readStackArg(4) & 0xffff_ffffn) >>> 0;
			const secProtect = getSectionProtects(mem).get(secHandle) ?? PAGE_READWRITE;
			let viewSize = 0x30000;
			if (pViewSize !== 0 && pViewSize + 8 <= mem.byteLength) {
				const v = Number(mem.readU64(pViewSize) & 0xffff_ffffn) >>> 0;
				if (v > viewSize) viewSize = v;
			}
			if (commitSize > viewSize) viewSize = commitSize;
			const alignedSize = (viewSize + 0xffff) & ~0xffff;
			const reqBase64 = (pBase !== 0 && pBase + 8 <= mem.byteLength)
				? mem.readU64(pBase)
				: 0n;
			const reqBase = (reqBase64 > 0n && reqBase64 + BigInt(alignedSize) <= BigInt(mem.byteLength))
				? (Number(reqBase64) >>> 0)
				: 0;
			let mapped = mem.virtualAlloc(reqBase, alignedSize, MEM_COMMIT | MEM_RESERVE, secProtect);
			if (mapped === 0 && reqBase !== 0) {
				mapped = mem.virtualAlloc(0, alignedSize, MEM_COMMIT | MEM_RESERVE, secProtect);
			}
			if (mapped !== 0) {
				if (pBase !== 0 && pBase + 8 <= mem.byteLength) mem.writeU64(pBase, BigInt(mapped >>> 0));
				if (pViewSize !== 0 && pViewSize + 8 <= mem.byteLength) mem.writeU64(pViewSize, BigInt(alignedSize >>> 0));
				status = 0;
			} else {
				status = 0xc000_0017; // STATUS_NO_MEMORY
			}
			break;
		}

		case 'ZwUnmapViewOfSection':
		case 'ZwUnmapViewOfSectionEx': {
			const base = ptr32(arg1);
			if (base !== 0) mem.virtualFree(base);
			status = 0;
			break;
		}

		case 'ZwAllocateVirtualMemory':
		case 'ZwAllocateVirtualMemoryEx': {
			const pBase = ptr32(arg1);
			const pSize = ptr32(arg3);
			if (pBase !== 0 && pSize !== 0 && pBase + 8 <= mem.byteLength && pSize + 8 <= mem.byteLength) {
				const reqBase = Number(mem.readU64(pBase) & 0xffff_ffffn) >>> 0;
				const reqSize = Math.max(0x1000, Number(mem.readU64(pSize) & 0xffff_ffffn) >>> 0);
				const alignedSize = (reqSize + 0xfff) & ~0xfff;
				const alloc = mem.virtualAlloc(reqBase, alignedSize);
				if (alloc !== 0) {
					mem.writeU64(pBase, BigInt(alloc >>> 0));
					mem.writeU64(pSize, BigInt(alignedSize >>> 0));
					status = 0;
				} else {
					status = 0xc000_0017; // STATUS_NO_MEMORY
				}
			} else {
				status = 0xc000_000d; // STATUS_INVALID_PARAMETER
			}
			break;
		}

		case 'ZwFreeVirtualMemory': {
			const pBase = ptr32(arg1);
			if (pBase !== 0 && pBase + 8 <= mem.byteLength) {
				const base = Number(mem.readU64(pBase) & 0xffff_ffffn) >>> 0;
				if (base !== 0) mem.virtualFree(base);
			}
			status = 0;
			break;
		}

		case 'ZwProtectVirtualMemory': {
			const pOldProtect = ptr32(readStackArg(4));
			if (pOldProtect !== 0 && pOldProtect + 4 <= mem.byteLength) {
				mem.writeU32(pOldProtect, 0x40); // PAGE_EXECUTE_READWRITE
			}
			status = 0;
			break;
		}

		case 'ZwQueryVirtualMemory': {
			const baseAddr = arg1 & ~0xfffn;
			const infoClass = Number(arg2 & 0xffff_ffffn) >>> 0;
			const pBuf = ptr32(arg3);
			const bufLen = Number(readStackArg(4) & 0xffff_ffffn) >>> 0;
			const pRetLen = ptr32(readStackArg(5));
			if (infoClass === 0 && pBuf !== 0 && bufLen >= 48 && pBuf + 48 <= mem.byteLength) {
				// MEMORY_BASIC_INFORMATION64 (48 bytes)
				mem.zero(pBuf, 48);
				mem.writeU64(pBuf + 0, baseAddr); // BaseAddress
				mem.writeU64(pBuf + 8, baseAddr); // AllocationBase
				mem.writeU32(pBuf + 16, 0x40); // AllocationProtect = PAGE_EXECUTE_READWRITE
				mem.writeU64(pBuf + 24, 0x10000n); // RegionSize
				mem.writeU32(pBuf + 32, 0x1000); // State = MEM_COMMIT
				mem.writeU32(pBuf + 36, 0x40); // Protect = PAGE_EXECUTE_READWRITE
				mem.writeU32(pBuf + 40, 0x20000); // Type = MEM_PRIVATE
				if (pRetLen !== 0 && pRetLen + 8 <= mem.byteLength) mem.writeU64(pRetLen, 48n);
			}
			status = 0;
			break;
		}

		case 'ZwQueryInformationProcess': {
			const infoClass = Number(arg1 & 0xffff_ffffn) >>> 0;
			const pBuf = ptr32(arg2);
			const bufLen = Number(arg3 & 0xffff_ffffn) >>> 0;
			const pRetLen = ptr32(readStackArg(4));
			if (infoClass === 7) {
				// ProcessDebugPort -> 0 (no debugger)
				if (pBuf !== 0 && bufLen >= 8 && pBuf + 8 <= mem.byteLength) mem.writeU64(pBuf, 0n);
				if (pRetLen !== 0 && pRetLen + 4 <= mem.byteLength) mem.writeU32(pRetLen, 8);
			} else if (infoClass === 0x1e) {
				// ProcessDebugObjectHandle -> STATUS_PORT_NOT_SET
				if (pBuf !== 0 && bufLen >= 8 && pBuf + 8 <= mem.byteLength) mem.writeU64(pBuf, 0n);
				status = 0xc000_0353;
			} else if (infoClass === 0x1f) {
				// ProcessDebugFlags -> 1 (NoDebugInherit = no debugger)
				if (pBuf !== 0 && bufLen >= 4 && pBuf + 4 <= mem.byteLength) mem.writeU32(pBuf, 1);
				if (pRetLen !== 0 && pRetLen + 4 <= mem.byteLength) mem.writeU32(pRetLen, 4);
			} else if (infoClass === 0x1a) {
				// ProcessWow64Information -> 0 (native 64-bit)
				if (pBuf !== 0 && bufLen >= 8 && pBuf + 8 <= mem.byteLength) mem.writeU64(pBuf, 0n);
				if (pRetLen !== 0 && pRetLen + 4 <= mem.byteLength) mem.writeU32(pRetLen, 8);
			} else {
				const written = Math.min(bufLen, 64);
				if (pBuf !== 0 && written > 0 && pBuf + written <= mem.byteLength) mem.zero(pBuf, written);
				if (pRetLen !== 0 && pRetLen + 4 <= mem.byteLength) mem.writeU32(pRetLen, written >>> 0);
			}
			break;
		}

		case 'ZwQueryPerformanceCounter': {
			const pCounter = ptr32(arg0);
			const pFreq = ptr32(arg1);
			guestTimeline.advanceInstructions(600);
			if (pCounter !== 0 && pCounter + 8 <= mem.byteLength) {
				mem.writeU64(pCounter, guestQpcTicks());
			}
			if (pFreq !== 0 && pFreq + 8 <= mem.byteLength) {
				mem.writeU64(pFreq, GUEST_QPC_FREQUENCY);
			}
			status = 0;
			break;
		}

		case 'ZwQuerySystemTime': {
			const pTime = ptr32(arg0);
			guestTimeline.advanceInstructions(600);
			if (pTime !== 0 && pTime + 8 <= mem.byteLength) {
				mem.writeU64(pTime, GUEST_FILETIME_BASE + guestQpcTicks() * 100n);
			}
			status = 0;
			break;
		}

		case 'ZwDuplicateObject': {
			// NTSTATUS ZwDuplicateObject(SrcProc=r10, SrcHandle=rdx, DstProc=r8, *DstHandle=r9, ...)
			const pTargetHandle = ptr32(arg3);
			if (pTargetHandle !== 0 && pTargetHandle + 8 <= mem.byteLength) {
				mem.writeU64(pTargetHandle, arg1 !== 0n ? arg1 : 0x100n);
			}
			status = 0;
			break;
		}

		case 'ZwOpenProcessToken':
		case 'ZwOpenProcessTokenEx': {
			// NTSTATUS ZwOpenProcessToken(ProcHandle=r10, DesiredAccess=rdx, *TokenHandle=r8)
			const pToken = ptr32(zwName === 'ZwOpenProcessTokenEx' ? arg3 : arg2);
			if (pToken !== 0 && pToken + 8 <= mem.byteLength) {
				mem.writeU64(pToken, 0x200n);
			}
			status = 0;
			break;
		}

		case 'ZwQueryInformationToken': {
			// NTSTATUS ZwQueryInformationToken(Token=r10, InfoClass=rdx, Buf=r8, BufLen=r9, *RetLen=[rsp+0x28])
			const pBuf = ptr32(arg2);
			const bufLen = Number(arg3 & 0xffff_ffffn) >>> 0;
			const pRetLen = ptr32(readStackArg(4));
			const written = Math.min(bufLen, 64);
			if (pBuf !== 0 && written > 0 && pBuf + written <= mem.byteLength) {
				mem.zero(pBuf, written);
			}
			if (pRetLen !== 0 && pRetLen + 4 <= mem.byteLength) {
				mem.writeU32(pRetLen, written >>> 0);
			}
			status = 0;
			break;
		}

		case 'ZwSetInformationThread': {
			// Real Windows ntoskrnl rejects process pseudohandle (-1) with STATUS_OBJECT_TYPE_MISMATCH,
			// null handle with STATUS_INVALID_HANDLE, and ThreadHideFromDebugger (0x11) with non-zero
			// ThreadInformationLength or non-null ThreadInformation (STATUS_INFO_LENGTH_MISMATCH).
			const infoClass = Number(arg1 & 0xffff_ffffn) >>> 0;
			const infoLen = Number(arg3 & 0xffff_ffffn) >>> 0;
			if (arg0 === 0xffff_ffff_ffff_ffffn) {
				status = 0xc000_0024; // STATUS_OBJECT_TYPE_MISMATCH
			} else if (arg0 === 0n) {
				status = 0xc000_0008; // STATUS_INVALID_HANDLE
			} else if (infoClass === 0x11 && (arg2 !== 0n || infoLen !== 0)) {
				status = 0xc000_0004; // STATUS_INFO_LENGTH_MISMATCH
			} else {
				status = 0;
			}
			break;
		}

		case 'ZwQueryInformationThread': {
			// NTSTATUS ZwQueryInformationThread(hThread=r10, InfoClass=rdx, Buf=r8, BufLen=r9, *RetLen=[rsp+0x28])
			const infoClass = Number(arg1 & 0xffff_ffffn) >>> 0;
			const pBuf = ptr32(arg2);
			const bufLen = Number(arg3 & 0xffff_ffffn) >>> 0;
			const pRetLen = ptr32(readStackArg(4));
			if (infoClass === 0x11) {
				// ThreadHideFromDebugger: report TRUE (1) after ZwSetInformationThread(0x11)
				if (pBuf !== 0 && bufLen >= 1 && pBuf + 1 <= mem.byteLength) {
					mem.writeU8(pBuf, 1);
				}
				if (pRetLen !== 0 && pRetLen + 4 <= mem.byteLength) {
					mem.writeU32(pRetLen, 1);
				}
				status = 0;
			} else {
				const written = Math.min(bufLen, 64);
				if (pBuf !== 0 && written > 0 && pBuf + written <= mem.byteLength) {
					mem.zero(pBuf, written);
				}
				if (pRetLen !== 0 && pRetLen + 4 <= mem.byteLength) {
					mem.writeU32(pRetLen, written >>> 0);
				}
				status = 0;
			}
			break;
		}

		case 'ZwOpenMutant': {
			// No external mutants exist in the HLE kernel; returning STATUS_SUCCESS
			// makes probes like \Device\ProcmonExternalLogger appear active.
			const pHandle = ptr32(arg0);
			if (pHandle !== 0 && pHandle + 8 <= mem.byteLength) {
				mem.writeU64(pHandle, 0n);
			}
			status = 0xc000_0034; // STATUS_OBJECT_NAME_NOT_FOUND
			break;
		}

		case 'ZwRaiseHardError': {
			// Hard errors are fatal guest notifications; never return to caller (returning 0
			// lets Hyperion's post-error teardown call 0x0 and slide into TEB_ADDR 0x2000).
			const errStatus = Number(arg0 & 0xffff_ffffn) >>> 0;
			const nParams = Math.min(4, Number(arg1 & 0xffff_ffffn) >>> 0);
			const pParams = ptr32(arg3);
			const parts: string[] = [];
			if (pParams !== 0 && pParams + nParams * 8 <= mem.byteLength) {
				for (let i = 0; i < nParams; i++) {
					const pUs = ptr32(mem.readU64(pParams + i * 8));
					if (pUs > 0x1000 && pUs + 16 <= mem.byteLength) {
						const len = mem.readU16(pUs);
						const bufAddr = ptr32(mem.readU64(pUs + 8));
						if (len > 0 && len <= 1024 && bufAddr > 0x1000 && bufAddr + len <= mem.byteLength) {
							let s = '';
							for (let j = 0; j + 1 < len; j += 2) {
								s += String.fromCharCode(mem.readU16(bufAddr + j));
							}
							parts.push(s.replace(/\s+/g, ' ').trim());
						}
					}
				}
			}
			if (log && log.length < 256) {
				log.push({ rip: rip32, ssn, name: zwName, status: errStatus });
			}
			recordDirectSyscall(rip32, ssn, zwName, [arg0, arg1, arg2, arg3, arg4, arg5], errStatus);
			x64.rax = BigInt(errStatus);
			x64.halted = true;
			const detail = parts.length > 0 ? `: ${parts.join(' | ')}` : '';
			throw new Error(`Guest ZwRaiseHardError(0x${errStatus.toString(16)}) at 0x${rip.toString(16)}${detail}`);
		}

		case 'ZwTerminateProcess': {
			// Neutralize Hyperion anti-tamper self-termination calls so execution continues.
			status = 0;
			break;
		}

		default: {
			// ZwClose, ZwSetInformationThread, ZwQueryInformationThread, ZwDelayExecution, etc.
			status = 0;
			break;
		}
	}

	if (log && log.length < 256) {
		log.push({ rip: rip32, ssn, name: zwName, status });
	}
	recordDirectSyscall(rip32, ssn, zwName, [arg0, arg1, arg2, arg3, arg4, arg5], status);
	x64.rax = BigInt(status >>> 0);
	x64.rip = (rip + 2n) & MASK64;
	return true;
}
