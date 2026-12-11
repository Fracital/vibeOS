// ReactOS/LibreNT-faithful ntdll.dll native system call table (Part 2).
// Integrates NtObjectManager, AlpcBus, CsrssServer, LocalSecurityAuthority,
// and NtRegistry with automatic Zw* -> Nt* syscall aliasing.

import {
	AlpcBus,
	type AlpcConnectPortOptions,
	type AlpcCreatePortOptions,
	type AlpcMessageInput,
	type AlpcPortHandler,
} from '../alpc';
import {
	CsrssServer,
	HardErrorResponseOption,
	type CsrClientReply,
	type CsrClientRequest,
	type HardErrorResponseCode,
	type HardErrorResponseOptionCode,
} from '../csrss';
import {
	LocalSecurityAuthority,
	TokenInformationClass,
	type AccessToken,
	type PrivilegeName,
	type TokenInformationClassCode,
	type TokenInfoValue,
} from '../lsass';
import {
	DEFAULT_WINE_PREFIX,
	DuplicateHandleOptions,
	NtExecutiveStatus,
	NtObjectAttributes,
	NtObjectManager,
	normalizeNtPath,
	normalizePosixPath,
	type NtExecutiveStatusCode,
	type NtObjectDirectoryEntry,
	type NtObjectHeader,
	type NtSymbolicLinkBody,
} from '../objectManager';
import { NtRegistry, normalizeRegistryPath } from '../registry';
import {
	FileAttributes,
	INVALID_HANDLE_VALUE,
	NtAccessMask,
	NtFileDisposition,
	NtStatus,
	RegValueType,
	WINDOWS_VERSION_PROFILES,
	type NtFileDispositionValue,
	type NtFsLike,
	type NtFsStat,
	type NtHandle,
	type RegValue,
} from '../types';

export const NtdllStatus = {
	...NtExecutiveStatus,
	STATUS_WAIT_0: 0x00000000,
	STATUS_ABANDONED_WAIT_0: 0x00000080,
	STATUS_USER_APC: 0x000000c0,
	STATUS_TIMEOUT: 0x00000102,
	STATUS_NO_YIELD_PERFORMED: 0x40000024,
	STATUS_INVALID_INFO_CLASS: 0xc0000003,
	STATUS_INFO_LENGTH_MISMATCH: 0xc0000004,
	STATUS_INVALID_CID: 0xc000000b,
	STATUS_CONFLICTING_ADDRESSES: 0xc0000018,
	STATUS_BUFFER_TOO_SMALL: 0xc0000023,
	STATUS_MUTANT_NOT_OWNED: 0xc0000046,
	STATUS_SEMAPHORE_LIMIT_EXCEEDED: 0xc0000047,
	STATUS_NO_TOKEN: 0xc000007c,
	STATUS_MEMORY_NOT_ALLOCATED: 0xc00000a0,
	STATUS_PIPE_EMPTY: 0xc00000d9,
	STATUS_PROCESS_IS_TERMINATING: 0xc000010a,
	STATUS_PIPE_BROKEN: 0xc000014b,
	STATUS_NOT_FOUND: 0xc0000225,
} as const;

export type NtdllStatusCode =
	| NtExecutiveStatusCode
	| (typeof NtdllStatus)[keyof typeof NtdllStatus];

export const CURRENT_PROCESS_HANDLE: NtHandle = -1;
export const CURRENT_THREAD_HANDLE: NtHandle = -2;
export const PAGE_SIZE = 0x1000;
export const ALLOCATION_GRANULARITY = 0x10000;

export const FileInformationClass = {
	FileDirectoryInformation: 1,
	FileBasicInformation: 4,
	FileStandardInformation: 5,
	FileInternalInformation: 6,
	FileNameInformation: 9,
	FileDispositionInformation: 13,
	FilePositionInformation: 14,
	FileEndOfFileInformation: 20,
} as const;

export type FileInformationClassCode =
	(typeof FileInformationClass)[keyof typeof FileInformationClass];

export const FsInformationClass = {
	FileFsVolumeInformation: 1,
	FileFsSizeInformation: 3,
	FileFsAttributeInformation: 5,
} as const;

export type FsInformationClassCode =
	(typeof FsInformationClass)[keyof typeof FsInformationClass];

export const MemoryInformationClass = {
	MemoryBasicInformation: 0,
	MemorySectionName: 2,
} as const;

export type MemoryInformationClassCode =
	(typeof MemoryInformationClass)[keyof typeof MemoryInformationClass];

export const MemoryAllocationType = {
	MEM_COMMIT: 0x00001000,
	MEM_RESERVE: 0x00002000,
	MEM_DECOMMIT: 0x00004000,
	MEM_RELEASE: 0x00008000,
	MEM_FREE: 0x00010000,
	MEM_PRIVATE: 0x00020000,
	MEM_MAPPED: 0x00040000,
	MEM_TOP_DOWN: 0x00100000,
} as const;

export const PageProtection = {
	PAGE_NOACCESS: 0x01,
	PAGE_READONLY: 0x02,
	PAGE_READWRITE: 0x04,
	PAGE_WRITECOPY: 0x08,
	PAGE_EXECUTE: 0x10,
	PAGE_EXECUTE_READ: 0x20,
	PAGE_EXECUTE_READWRITE: 0x40,
	PAGE_GUARD: 0x100,
} as const;

export const SectionInherit = {
	ViewShare: 1,
	ViewUnmap: 2,
} as const;

export const KeyDisposition = {
	REG_CREATED_NEW_KEY: 1,
	REG_OPENED_EXISTING_KEY: 2,
} as const;

export const KeyInformationClass = {
	KeyBasicInformation: 0,
	KeyNodeInformation: 1,
	KeyFullInformation: 2,
	KeyNameInformation: 3,
} as const;

export type KeyInformationClassCode =
	(typeof KeyInformationClass)[keyof typeof KeyInformationClass];

export const KeyValueInformationClass = {
	KeyValueBasicInformation: 0,
	KeyValueFullInformation: 1,
	KeyValuePartialInformation: 2,
} as const;

export type KeyValueInformationClassCode =
	(typeof KeyValueInformationClass)[keyof typeof KeyValueInformationClass];

export const EventType = {
	NotificationEvent: 0,
	SynchronizationEvent: 1,
} as const;

export type EventTypeCode = (typeof EventType)[keyof typeof EventType];

export const TimerType = {
	NotificationTimer: 0,
	SynchronizationTimer: 1,
} as const;

export type TimerTypeCode = (typeof TimerType)[keyof typeof TimerType];

export const WaitType = {
	WaitAll: 0,
	WaitAny: 1,
} as const;

export type WaitTypeCode = (typeof WaitType)[keyof typeof WaitType];

export const ObjectInformationClass = {
	ObjectBasicInformation: 0,
	ObjectNameInformation: 1,
	ObjectTypeInformation: 2,
} as const;

export type ObjectInformationClassCode =
	(typeof ObjectInformationClass)[keyof typeof ObjectInformationClass];

export const SystemInformationClass = {
	SystemBasicInformation: 0,
	SystemProcessorInformation: 1,
	SystemPerformanceInformation: 2,
	SystemTimeOfDayInformation: 3,
	SystemProcessInformation: 5,
	SystemModuleInformation: 11,
	SystemHandleInformation: 16,
} as const;

export type SystemInformationClassCode =
	(typeof SystemInformationClass)[keyof typeof SystemInformationClass];

export const ProcessInformationClass = {
	ProcessBasicInformation: 0,
	ProcessDebugPort: 7,
	ProcessBasePriority: 14,
	ProcessDefaultHardErrorMode: 12,
	ProcessPriorityClass: 18,
	ProcessSessionInformation: 24,
	ProcessWow64Information: 26,
	ProcessImageFileName: 27,
	ProcessBreakOnTermination: 29,
} as const;

export type ProcessInformationClassCode =
	(typeof ProcessInformationClass)[keyof typeof ProcessInformationClass];

export const ThreadInformationClass = {
	ThreadBasicInformation: 0,
	ThreadTimes: 1,
	ThreadPriority: 2,
	ThreadImpersonationToken: 5,
	ThreadQuerySetWin32StartAddress: 9,
	ThreadIdealProcessor: 13,
	ThreadIsIoPending: 16,
	ThreadHideFromDebugger: 17,
} as const;

export type ThreadInformationClassCode =
	(typeof ThreadInformationClass)[keyof typeof ThreadInformationClass];

export const FsControlCode = {
	FSCTL_GET_COMPRESSION: 0x0009003c,
	FSCTL_SET_SPARSE: 0x000900c4,
	FSCTL_PIPE_LISTEN: 0x00110008,
	FSCTL_PIPE_PEEK: 0x0011400c,
	FSCTL_PIPE_WAIT: 0x00110018,
	FSCTL_PIPE_TRANSCEIVE: 0x0011c017,
} as const;

const WINDOWS_EPOCH_OFFSET_100NS = 116444736000000000n;
const PERF_COUNTER_FREQUENCY = 10_000_000n;

export function unixMsToFileTime(ms: number): bigint {
	return BigInt(Math.trunc(ms)) * 10000n + WINDOWS_EPOCH_OFFSET_100NS;
}

/**
 * Normalize a native NT syscall name by mapping Zw* aliases to their canonical Nt* form.
 */
export function normalizeNtSyscallName(fn: string): string {
	if (fn.length > 2 && fn.startsWith('Zw') && fn[2] >= 'A' && fn[2] <= 'Z') {
		return `Nt${fn.slice(2)}`;
	}
	return fn;
}

const SUPPORTED_SYSCALLS = [
	// Files & I/O
	'NtCreateFile',
	'NtOpenFile',
	'NtReadFile',
	'NtWriteFile',
	'NtClose',
	'NtQueryInformationFile',
	'NtSetInformationFile',
	'NtQueryDirectoryFile',
	'NtQueryVolumeInformationFile',
	'NtDeviceIoControlFile',
	'NtFsControlFile',
	'NtFlushBuffersFile',
	'NtDeleteFile',
	'NtQueryAttributesFile',
	'NtQueryFullAttributesFile',
	'NtCreateNamedPipeFile',
	// Virtual Memory & Sections
	'NtAllocateVirtualMemory',
	'NtFreeVirtualMemory',
	'NtProtectVirtualMemory',
	'NtQueryVirtualMemory',
	'NtReadVirtualMemory',
	'NtWriteVirtualMemory',
	'NtCreateSection',
	'NtOpenSection',
	'NtMapViewOfSection',
	'NtUnmapViewOfSection',
	// Registry
	'NtCreateKey',
	'NtOpenKey',
	'NtOpenKeyEx',
	'NtQueryValueKey',
	'NtSetValueKey',
	'NtDeleteValueKey',
	'NtDeleteKey',
	'NtEnumerateKey',
	'NtEnumerateValueKey',
	'NtQueryKey',
	'NtFlushKey',
	'NtNotifyChangeKey',
	// Sync & Object Manager
	'NtCreateEvent',
	'NtOpenEvent',
	'NtSetEvent',
	'NtResetEvent',
	'NtPulseEvent',
	'NtClearEvent',
	'NtQueryEvent',
	'NtCreateMutant',
	'NtOpenMutant',
	'NtReleaseMutant',
	'NtCreateSemaphore',
	'NtOpenSemaphore',
	'NtReleaseSemaphore',
	'NtCreateTimer',
	'NtSetTimer',
	'NtCancelTimer',
	'NtWaitForSingleObject',
	'NtWaitForMultipleObjects',
	'NtSignalAndWaitForSingleObject',
	'NtDelayExecution',
	'NtYieldExecution',
	'NtQueryObject',
	'NtDuplicateObject',
	'NtOpenDirectoryObject',
	'NtQueryDirectoryObject',
	'NtOpenSymbolicLinkObject',
	'NtQuerySymbolicLinkObject',
	// Process, Thread, Token, I/O Completion, Time
	'NtQuerySystemInformation',
	'NtQueryInformationProcess',
	'NtSetInformationProcess',
	'NtQueryInformationThread',
	'NtSetInformationThread',
	'NtOpenProcess',
	'NtTerminateProcess',
	'NtCreateThreadEx',
	'NtSuspendThread',
	'NtResumeThread',
	'NtTerminateThread',
	'NtOpenProcessToken',
	'NtOpenThreadToken',
	'NtQueryInformationToken',
	'NtAdjustPrivilegesToken',
	'NtQuerySystemTime',
	'NtQueryPerformanceCounter',
	'NtCreateIoCompletion',
	'NtSetIoCompletion',
	'NtRemoveIoCompletion',
	'NtRaiseHardError',
	// ALPC
	'NtCreatePort',
	'NtConnectPort',
	'NtRequestWaitReplyPort',
	'NtAlpcCreatePort',
	'NtAlpcConnectPort',
	'NtAlpcSendWaitReceivePort',
	'NtAlpcDisconnectPort',
	// CSR
	'CsrClientCallServer',
	'CsrGetProcessId',
	'CsrNewThread',
] as const;

export type SupportedNtSyscallName = (typeof SUPPORTED_SYSCALLS)[number];

const SUPPORTED_SYSCALL_SET = new Set<string>(SUPPORTED_SYSCALLS);

export function listSupportedSyscalls(): string[] {
	return [...SUPPORTED_SYSCALLS];
}

// Lightweight in-memory NtFsLike fallback when no VFS is supplied.
export class MemoryNtFs implements NtFsLike {
	private readonly files = new Map<string, { data: Uint8Array; mtimeMs: number }>();
	private readonly dirs = new Set<string>(['/']);
	private readonly encoder = new TextEncoder();
	private readonly decoder = new TextDecoder();

	private norm(p: string): string {
		return normalizePosixPath(p);
	}

	private parentOf(p: string): string {
		const idx = p.lastIndexOf('/');
		return idx <= 0 ? '/' : p.slice(0, idx);
	}

	async readFile(path: string): Promise<string> {
		return this.decoder.decode(await this.readFileBytes(path));
	}

	async writeFile(path: string, data: string): Promise<void> {
		await this.writeFileBytes(path, this.encoder.encode(data));
	}

	async readFileBytes(path: string): Promise<Uint8Array> {
		const np = this.norm(path);
		const entry = this.files.get(np);
		if (!entry) throw new Error(`ENOENT: ${np}`);
		return entry.data.slice();
	}

	async writeFileBytes(path: string, data: Uint8Array): Promise<void> {
		const np = this.norm(path);
		const parent = this.parentOf(np);
		if (!this.dirs.has(parent)) {
			throw new Error(`ENOENT parent directory: ${parent}`);
		}
		this.files.set(np, { data: data.slice(), mtimeMs: Date.now() });
	}

	async readdir(path: string): Promise<string[]> {
		const np = this.norm(path);
		if (!this.dirs.has(np)) throw new Error(`ENOENT directory: ${np}`);
		const prefix = np === '/' ? '/' : `${np}/`;
		const names = new Set<string>();
		for (const d of this.dirs) {
			if (d !== np && d.startsWith(prefix)) {
				const rest = d.slice(prefix.length);
				if (rest && !rest.includes('/')) names.add(rest);
			}
		}
		for (const f of this.files.keys()) {
			if (f.startsWith(prefix)) {
				const rest = f.slice(prefix.length);
				if (rest && !rest.includes('/')) names.add(rest);
			}
		}
		return [...names].sort((a, b) => a.localeCompare(b));
	}

	async mkdir(path: string, opts?: { recursive?: boolean }): Promise<void> {
		const np = this.norm(path);
		if (this.dirs.has(np)) return;
		if (opts?.recursive) {
			const parts = np.split('/').filter(Boolean);
			let cur = '';
			for (const part of parts) {
				cur += `/${part}`;
				this.dirs.add(cur);
			}
			return;
		}
		const parent = this.parentOf(np);
		if (!this.dirs.has(parent)) throw new Error(`ENOENT parent: ${parent}`);
		this.dirs.add(np);
	}

	async rm(path: string, opts?: { recursive?: boolean }): Promise<void> {
		const np = this.norm(path);
		if (this.files.delete(np)) return;
		if (!this.dirs.has(np)) throw new Error(`ENOENT: ${np}`);
		const prefix = np === '/' ? '/' : `${np}/`;
		const hasChildren =
			[...this.files.keys()].some((k) => k.startsWith(prefix)) ||
			[...this.dirs].some((d) => d !== np && d.startsWith(prefix));
		if (hasChildren && !opts?.recursive) {
			throw new Error(`ENOTEMPTY: ${np}`);
		}
		for (const f of [...this.files.keys()]) {
			if (f.startsWith(prefix)) this.files.delete(f);
		}
		for (const d of [...this.dirs]) {
			if (d === np || d.startsWith(prefix)) this.dirs.delete(d);
		}
	}

	async exists(path: string): Promise<boolean> {
		const np = this.norm(path);
		return this.files.has(np) || this.dirs.has(np);
	}

	async stat(path: string): Promise<NtFsStat> {
		const np = this.norm(path);
		const f = this.files.get(np);
		if (f) {
			return { isFile: true, isDirectory: false, size: f.data.byteLength, mtimeMs: f.mtimeMs };
		}
		if (this.dirs.has(np)) {
			return { isFile: false, isDirectory: true, size: 0, mtimeMs: Date.now() };
		}
		throw new Error(`ENOENT: ${np}`);
	}

	async rename(from: string, to: string): Promise<void> {
		const nf = this.norm(from);
		const nt = this.norm(to);
		const f = this.files.get(nf);
		if (!f) throw new Error(`ENOENT: ${nf}`);
		this.files.delete(nf);
		this.files.set(nt, f);
	}
}

function matchNtWildcard(name: string, pattern: string): boolean {
	if (!pattern || pattern === '*' || pattern === '*.*') return true;
	const escaped = pattern
		.toLowerCase()
		.replace(/[.+^${}()|[\]\\]/g, '\\$&')
		.replace(/\*/g, '.*')
		.replace(/\?/g, '.');
	return new RegExp(`^${escaped}$`).test(name.toLowerCase());
}

function alignUp(value: number, alignment: number): number {
	return Math.ceil(value / alignment) * alignment;
}

function alignDown(value: number, alignment: number): number {
	return Math.floor(value / alignment) * alignment;
}

// --- Internal object body structures ---

interface FileObjectBody {
	kind: 'file';
	posixPath: string;
	winPath: string;
	isDirectory: boolean;
	position: number;
	deleteOnClose: boolean;
	attributes: number;
	dirEnumIndex: number;
	dirEnumSnapshot: string[] | null;
	inode: number;
	sparse: boolean;
	compressed: boolean;
}

interface NamedPipeBody {
	kind: 'namedPipe';
	pipeName: string;
	maxInstances: number;
	inboundQuota: number;
	outboundQuota: number;
	messageMode: boolean;
	listening: boolean;
	closed: boolean;
	queue: Uint8Array[];
}

interface KeyObjectBody {
	kind: 'key';
	keyPath: string;
	accessMask: number;
}

interface EventObjectBody {
	kind: 'event';
	ntTypeName: 'Event';
	eventType: EventTypeCode;
	signaled: boolean;
}

interface MutantObjectBody {
	kind: 'mutant';
	ntTypeName: 'Mutant';
	ownerTid: number | null;
	holdCount: number;
	abandoned: boolean;
}

interface SemaphoreObjectBody {
	kind: 'semaphore';
	ntTypeName: 'Semaphore';
	count: number;
	maximumCount: number;
}

interface TimerObjectBody {
	kind: 'timer';
	ntTypeName: 'Timer';
	timerType: TimerTypeCode;
	signaled: boolean;
	dueTimeMs: number | null;
	periodMs: number;
	timeoutHandle: ReturnType<typeof setTimeout> | null;
}

interface IoCompletionPacket {
	keyContext: number;
	apcContext: number;
	ioStatus: NtdllStatusCode;
	ioStatusInformation: number;
}

interface IoCompletionObjectBody {
	kind: 'ioCompletion';
	ntTypeName: 'IoCompletion';
	maxConcurrentThreads: number;
	queue: IoCompletionPacket[];
}

interface SectionObjectBody {
	kind: 'section';
	ntTypeName: 'Section';
	maximumSize: number;
	pageProtection: number;
	allocationAttributes: number;
	fileHandle: NtHandle | null;
	backingPosixPath: string | null;
	buffer: Uint8Array;
}

interface ProcessObjectBody {
	kind: 'process';
	pid: number;
}

interface ThreadObjectBody {
	kind: 'thread';
	pid: number;
	tid: number;
}

interface TokenObjectBody {
	kind: 'token';
	lsaTokenHandle: number;
}

// --- Process, thread, and virtual memory records ---

interface VirtualRegion {
	baseAddress: number;
	allocationBase: number;
	size: number;
	state: number;
	protect: number;
	allocationProtect: number;
	type: number;
	buffer: Uint8Array;
	sectionHandle?: NtHandle;
	sectionOffset?: number;
	sectionName?: string;
}

export interface NtProcessState {
	pid: number;
	parentPid: number;
	sessionId: number;
	imageName: string;
	commandLine: string;
	basePriority: number;
	priorityClass: number;
	hardErrorMode: number;
	breakOnTermination: boolean;
	terminated: boolean;
	exitStatus: NtdllStatusCode;
	createdAt: number;
	pebAddress: number;
	tokenHandle: number;
	nextAllocBase: number;
	regions: Map<number, VirtualRegion>;
	threads: Set<number>;
}

export interface NtThreadState {
	tid: number;
	pid: number;
	startAddress: number;
	parameter: number;
	priority: number;
	idealProcessor: number;
	suspendCount: number;
	terminated: boolean;
	exitStatus: NtdllStatusCode;
	hideFromDebugger: boolean;
	impersonationTokenHandle: number | null;
	createdAt: number;
	tebAddress: number;
}

interface RegistryWatcher {
	keyPathLower: string;
	watchTree: boolean;
	completionFilter: number;
	eventHandle: NtHandle;
	pid: number;
	triggered: boolean;
	onChange?: (changedKey: string) => void;
}

export interface NtObjectAttributesInput {
	objectName?: string;
	rootDirectory?: NtHandle;
	attributes?: number;
}

export interface NtIoStatusBlock {
	status: NtdllStatusCode;
	information: number;
}

export interface NtdllSyscallTableOptions {
	objectManager?: NtObjectManager;
	alpc?: AlpcBus;
	csrss?: CsrssServer;
	lsass?: LocalSecurityAuthority;
	registry?: NtRegistry;
	fs?: NtFsLike;
	pid?: number;
	tid?: number;
	sessionId?: number;
	imageName?: string;
	commandLine?: string;
	prefix?: string;
	cwdPosix?: string;
}

export interface NtLoadedModuleInfo {
	baseAddress: number;
	imageSize: number;
	fullPathName: string;
	loadOrderIndex: number;
}

export class NtdllSyscallTable {
	readonly objectManager: NtObjectManager;
	readonly alpc: AlpcBus;
	readonly csrss: CsrssServer;
	readonly lsass: LocalSecurityAuthority;
	readonly registry: NtRegistry;
	readonly fs: NtFsLike;

	currentPid: number;
	currentTid: number;
	cwdPosix: string;

	private readonly processes = new Map<number, NtProcessState>();
	private readonly threads = new Map<number, NtThreadState>();
	private readonly registryWatchers: RegistryWatcher[] = [];
	private readonly modules: NtLoadedModuleInfo[];
	private readonly bootTimeMs: number;
	private readonly perfStartNs: bigint;

	private nextTid = 1204;
	private nextInode = 1000;
	private readonly syscallMap = new Map<string, (...args: unknown[]) => unknown>();

	constructor(options: NtdllSyscallTableOptions = {}) {
		this.bootTimeMs = Date.now();
		this.perfStartNs = BigInt(this.bootTimeMs) * 1_000_000n;

		const prefix = options.prefix ?? DEFAULT_WINE_PREFIX;
		this.objectManager = options.objectManager ?? new NtObjectManager(prefix);
		this.alpc = options.alpc ?? new AlpcBus(this.objectManager);
		this.lsass = options.lsass ?? new LocalSecurityAuthority();
		this.registry = options.registry ?? new NtRegistry(this.objectManager.prefix);
		this.fs = options.fs ?? new MemoryNtFs();

		const sessionId = options.sessionId ?? 1;
		if (options.csrss) {
			this.csrss = options.csrss;
		} else {
			this.csrss = new CsrssServer({ pid: 340, sessionId });
			this.csrss.start();
		}

		this.currentPid = options.pid ?? 1024;
		this.currentTid = options.tid ?? 1028;
		this.cwdPosix = options.cwdPosix ?? `${this.objectManager.prefix}/drive_c/Users/user`;

		// Ensure \Device\NamedPipe exists in the object namespace for named pipes.
		this.objectManager.createObject({
			type: 'Directory',
			path: '\\Device\\NamedPipe',
			pid: 4,
			permanent: true,
			openIfExists: true,
		});

		this.modules = [
			{
				baseAddress: 0x80000000,
				imageSize: 0x00800000,
				fullPathName: '\\SystemRoot\\System32\\ntoskrnl.exe',
				loadOrderIndex: 0,
			},
			{
				baseAddress: 0x77000000,
				imageSize: 0x001a0000,
				fullPathName: '\\SystemRoot\\System32\\ntdll.dll',
				loadOrderIndex: 1,
			},
			{
				baseAddress: 0x76000000,
				imageSize: 0x00120000,
				fullPathName: '\\SystemRoot\\System32\\kernel32.dll',
				loadOrderIndex: 2,
			},
		];

		// Seed current process and primary thread with an LSA token.
		const logon = this.lsass.logonUser('user', null, '');
		const defaultTokenHandle = logon.ok && logon.value ? logon.value.tokenHandle : 0;

		const proc: NtProcessState = {
			pid: this.currentPid,
			parentPid: 340,
			sessionId,
			imageName: options.imageName ?? 'vibeos.exe',
			commandLine: options.commandLine ?? 'C:\\Windows\\System32\\vibeos.exe',
			basePriority: 8,
			priorityClass: 2,
			hardErrorMode: 0,
			breakOnTermination: false,
			terminated: false,
			exitStatus: NtdllStatus.STATUS_PENDING,
			createdAt: this.bootTimeMs,
			pebAddress: 0x7ffdf000,
			tokenHandle: defaultTokenHandle,
			nextAllocBase: 0x10000000,
			regions: new Map(),
			threads: new Set([this.currentTid]),
		};
		this.processes.set(this.currentPid, proc);

		const mainThread: NtThreadState = {
			tid: this.currentTid,
			pid: this.currentPid,
			startAddress: 0x00401000,
			parameter: 0,
			priority: 8,
			idealProcessor: 0,
			suspendCount: 0,
			terminated: false,
			exitStatus: NtdllStatus.STATUS_PENDING,
			hideFromDebugger: false,
			impersonationTokenHandle: null,
			createdAt: this.bootTimeMs,
			tebAddress: 0x7ffde000,
		};
		this.threads.set(this.currentTid, mainThread);

		if (this.csrss.isRunning() && !this.csrss.getProcess(this.currentPid)) {
			this.csrss.registerProcess(this.currentPid, proc.imageName, proc.parentPid, this.currentTid);
		}

		this.registerSyscallTable();
	}

	private registerSyscallTable(): void {
		for (const name of SUPPORTED_SYSCALLS) {
			const fn = (this as unknown as Record<string, unknown>)[name];
			if (typeof fn === 'function') {
				this.syscallMap.set(name, fn.bind(this) as (...args: unknown[]) => unknown);
			}
		}
	}

	hasSyscall(name: string): boolean {
		return SUPPORTED_SYSCALL_SET.has(normalizeNtSyscallName(name));
	}

	getSyscall(name: string): ((...args: unknown[]) => unknown) | undefined {
		return this.syscallMap.get(normalizeNtSyscallName(name));
	}

	dispatch<T = unknown>(name: string, ...args: unknown[]): T {
		const handler = this.getSyscall(name);
		if (!handler) {
			return { status: NtdllStatus.STATUS_NOT_IMPLEMENTED } as unknown as T;
		}
		return handler(...args) as T;
	}

	getProcessState(pid = this.currentPid): NtProcessState | undefined {
		return this.processes.get(pid);
	}

	getThreadState(tid = this.currentTid): NtThreadState | undefined {
		return this.threads.get(tid);
	}

	private resolveProcessFromHandle(processHandle: NtHandle): NtProcessState | null {
		if (processHandle === CURRENT_PROCESS_HANDLE) {
			return this.processes.get(this.currentPid) ?? null;
		}
		const obj = this.objectManager.getHandleObject<ProcessObjectBody>(
			this.currentPid,
			processHandle,
			'Process',
		);
		if (!obj || obj.body?.kind !== 'process') return null;
		return this.processes.get(obj.body.pid) ?? null;
	}

	private resolveThreadFromHandle(threadHandle: NtHandle): NtThreadState | null {
		if (threadHandle === CURRENT_THREAD_HANDLE) {
			return this.threads.get(this.currentTid) ?? null;
		}
		const obj = this.objectManager.getHandleObject<ThreadObjectBody>(
			this.currentPid,
			threadHandle,
			'Thread',
		);
		if (!obj || obj.body?.kind !== 'thread') return null;
		return this.threads.get(obj.body.tid) ?? null;
	}

	private resolveObjectPath(attrs?: NtObjectAttributesInput | string): string | null {
		if (attrs === undefined) return null;
		if (typeof attrs === 'string') {
			return attrs.trim() ? normalizeNtPath(attrs) : null;
		}
		const rawName = attrs.objectName?.trim();
		if (!rawName) return null;
		if (attrs.rootDirectory && attrs.rootDirectory !== 0 && attrs.rootDirectory !== INVALID_HANDLE_VALUE) {
			const rootObj = this.objectManager.getHandleObject(this.currentPid, attrs.rootDirectory);
			if (rootObj?.fullPath) {
				const base = rootObj.fullPath === '\\' ? '' : rootObj.fullPath;
				return normalizeNtPath(`${base}\\${rawName}`);
			}
		}
		return normalizeNtPath(rawName);
	}

	private resolveKeyPath(attrs: NtObjectAttributesInput | string): string | null {
		if (typeof attrs === 'string') return attrs.trim() || null;
		const rawName = attrs.objectName?.trim() ?? '';
		if (attrs.rootDirectory && attrs.rootDirectory !== 0 && attrs.rootDirectory !== INVALID_HANDLE_VALUE) {
			const rootObj = this.objectManager.getHandleObject<KeyObjectBody>(
				this.currentPid,
				attrs.rootDirectory,
				'Key',
			);
			if (!rootObj || rootObj.body?.kind !== 'key') return null;
			return rawName ? `${rootObj.body.keyPath}\\${rawName.replace(/^\\+/, '')}` : rootObj.body.keyPath;
		}
		return rawName || null;
	}

	private async resolveCaseInsensitivePosix(posixPath: string): Promise<string> {
		const parts = posixPath.split('/').filter(Boolean);
		if (parts.length === 0) return '/';
		let current = '';
		for (let i = 0; i < parts.length; i++) {
			const seg = parts[i];
			const direct = `${current}/${seg}`;
			if (await this.fs.exists(direct)) {
				current = direct;
				continue;
			}
			const dirToScan = current || '/';
			try {
				const entries = await this.fs.readdir(dirToScan);
				const match = entries.find((e) => e.toLowerCase() === seg.toLowerCase());
				if (match) {
					current = `${current}/${match}`;
					continue;
				}
			} catch {
				// Parent directory does not exist.
			}
			return `${current}/${parts.slice(i).join('/')}`;
		}
		return current || '/';
	}

	private getFileOrPipeObject(handle: NtHandle): NtObjectHeader<FileObjectBody | NamedPipeBody> | null {
		const fileObj = this.objectManager.getHandleObject<FileObjectBody | NamedPipeBody>(
			this.currentPid,
			handle,
			'File',
		);
		if (fileObj) return fileObj;
		const dirObj = this.objectManager.getHandleObject<FileObjectBody>(
			this.currentPid,
			handle,
			'Directory',
		);
		if (dirObj && dirObj.body?.kind === 'file') {
			return dirObj as NtObjectHeader<FileObjectBody | NamedPipeBody>;
		}
		return null;
	}

	private normalizePipePath(rawName: string): string {
		let p = rawName.trim().replace(/\//g, '\\');
		if (/^\\\\\.\\pipe\\/i.test(p)) {
			p = `\\Device\\NamedPipe\\${p.slice('\\\\.\\pipe\\'.length)}`;
		} else if (/^\\\?\?\\pipe\\/i.test(p)) {
			p = `\\Device\\NamedPipe\\${p.slice('\\??\\pipe\\'.length)}`;
		} else if (!/^\\Device\\NamedPipe\\/i.test(p)) {
			p = `\\Device\\NamedPipe\\${p.replace(/^\\+/, '')}`;
		}
		return normalizeNtPath(p);
	}

	private isNamedPipePath(rawPath: string): boolean {
		const p = rawPath.trim().replace(/\//g, '\\');
		return (
			/^\\\\\.\\pipe\\/i.test(p) ||
			/^\\\?\?\\pipe\\/i.test(p) ||
			/^\\Device\\NamedPipe\\/i.test(p)
		);
	}

	// =========================================================================
	// 1. Files & I/O
	// =========================================================================

	async NtCreateFile(
		winOrNtPath: string,
		desiredAccess: number = NtAccessMask.GENERIC_READ,
		createDisposition: NtFileDispositionValue = NtFileDisposition.FILE_OPEN,
		options?: {
			isDirectory?: boolean;
			fileAttributes?: number;
			cwdPosix?: string;
		},
	): Promise<{ status: NtdllStatusCode; handle: NtHandle; ioStatusBlock: NtIoStatusBlock }> {
		if (this.isNamedPipePath(winOrNtPath)) {
			const pipePath = this.normalizePipePath(winOrNtPath);
			const opened = this.objectManager.openObject<NamedPipeBody>(pipePath, {
				expectedType: 'File',
				pid: this.currentPid,
				accessMask: desiredAccess,
			});
			if (opened.status !== NtStatus.STATUS_SUCCESS) {
				return {
					status: opened.status,
					handle: INVALID_HANDLE_VALUE,
					ioStatusBlock: { status: opened.status, information: 0 },
				};
			}
			return {
				status: NtdllStatus.STATUS_SUCCESS,
				handle: opened.handle,
				ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: 1 },
			};
		}

		const isDirectory = options?.isDirectory ?? false;
		let posixPath = this.objectManager.windowsToPosix(winOrNtPath, options?.cwdPosix ?? this.cwdPosix);
		let exists = await this.fs.exists(posixPath);
		if (!exists) {
			const resolved = await this.resolveCaseInsensitivePosix(posixPath);
			if (resolved !== posixPath && (await this.fs.exists(resolved))) {
				posixPath = resolved;
				exists = true;
			}
		}
		const winPath = this.objectManager.posixToWindows(posixPath);

		let information = 1; // FILE_OPENED
		if (exists) {
			const st = await this.fs.stat(posixPath);
			if (createDisposition === NtFileDisposition.FILE_CREATE) {
				return {
					status: NtdllStatus.STATUS_OBJECT_NAME_COLLISION,
					handle: INVALID_HANDLE_VALUE,
					ioStatusBlock: { status: NtdllStatus.STATUS_OBJECT_NAME_COLLISION, information: 0 },
				};
			}
			if (isDirectory && !st.isDirectory) {
				return {
					status: NtdllStatus.STATUS_NOT_A_DIRECTORY,
					handle: INVALID_HANDLE_VALUE,
					ioStatusBlock: { status: NtdllStatus.STATUS_NOT_A_DIRECTORY, information: 0 },
				};
			}
			if (
				!isDirectory &&
				st.isDirectory &&
				(desiredAccess & (NtAccessMask.GENERIC_WRITE | NtAccessMask.FILE_WRITE_DATA)) !== 0
			) {
				return {
					status: NtdllStatus.STATUS_FILE_IS_A_DIRECTORY,
					handle: INVALID_HANDLE_VALUE,
					ioStatusBlock: { status: NtdllStatus.STATUS_FILE_IS_A_DIRECTORY, information: 0 },
				};
			}
			if (
				!st.isDirectory &&
				(createDisposition === NtFileDisposition.FILE_SUPERSEDE ||
					createDisposition === NtFileDisposition.FILE_OVERWRITE ||
					createDisposition === NtFileDisposition.FILE_OVERWRITE_IF)
			) {
				await this.fs.writeFileBytes(posixPath, new Uint8Array(0));
				information = createDisposition === NtFileDisposition.FILE_SUPERSEDE ? 0 : 3;
			}
			const body: FileObjectBody = {
				kind: 'file',
				posixPath,
				winPath,
				isDirectory: st.isDirectory,
				position: 0,
				deleteOnClose: false,
				attributes:
					options?.fileAttributes ??
					(st.isDirectory
						? FileAttributes.FILE_ATTRIBUTE_DIRECTORY
						: FileAttributes.FILE_ATTRIBUTE_ARCHIVE),
				dirEnumIndex: 0,
				dirEnumSnapshot: null,
				inode: this.nextInode++,
				sparse: false,
				compressed: false,
			};
			const created = this.objectManager.createObject<FileObjectBody>({
				type: st.isDirectory ? 'Directory' : 'File',
				body,
				pid: this.currentPid,
				accessMask: desiredAccess,
			});
			return {
				status: NtdllStatus.STATUS_SUCCESS,
				handle: created.handle,
				ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information },
			};
		}

		if (
			createDisposition === NtFileDisposition.FILE_OPEN ||
			createDisposition === NtFileDisposition.FILE_OVERWRITE
		) {
			return {
				status: NtdllStatus.STATUS_OBJECT_NAME_NOT_FOUND,
				handle: INVALID_HANDLE_VALUE,
				ioStatusBlock: { status: NtdllStatus.STATUS_OBJECT_NAME_NOT_FOUND, information: 0 },
			};
		}

		const parentDir = posixPath.slice(0, posixPath.lastIndexOf('/')) || '/';
		if (parentDir !== '/' && !(await this.fs.exists(parentDir))) {
			return {
				status: NtdllStatus.STATUS_OBJECT_PATH_NOT_FOUND,
				handle: INVALID_HANDLE_VALUE,
				ioStatusBlock: { status: NtdllStatus.STATUS_OBJECT_PATH_NOT_FOUND, information: 0 },
			};
		}

		if (isDirectory) {
			await this.fs.mkdir(posixPath, { recursive: false });
		} else {
			await this.fs.writeFileBytes(posixPath, new Uint8Array(0));
		}

		const body: FileObjectBody = {
			kind: 'file',
			posixPath,
			winPath,
			isDirectory,
			position: 0,
			deleteOnClose: false,
			attributes:
				options?.fileAttributes ??
				(isDirectory
					? FileAttributes.FILE_ATTRIBUTE_DIRECTORY
					: FileAttributes.FILE_ATTRIBUTE_ARCHIVE),
			dirEnumIndex: 0,
			dirEnumSnapshot: null,
			inode: this.nextInode++,
			sparse: false,
			compressed: false,
		};
		const created = this.objectManager.createObject<FileObjectBody>({
			type: isDirectory ? 'Directory' : 'File',
			body,
			pid: this.currentPid,
			accessMask: desiredAccess,
		});
		return {
			status: NtdllStatus.STATUS_SUCCESS,
			handle: created.handle,
			ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: 2 }, // FILE_CREATED
		};
	}

	async NtOpenFile(
		winOrNtPath: string,
		desiredAccess: number = NtAccessMask.GENERIC_READ,
		options?: { isDirectory?: boolean; cwdPosix?: string },
	): Promise<{ status: NtdllStatusCode; handle: NtHandle; ioStatusBlock: NtIoStatusBlock }> {
		return this.NtCreateFile(winOrNtPath, desiredAccess, NtFileDisposition.FILE_OPEN, options);
	}

	async NtReadFile(
		handle: NtHandle,
		length?: number,
		byteOffset?: number,
	): Promise<{ status: NtdllStatusCode; data: Uint8Array; bytesRead: number; ioStatusBlock: NtIoStatusBlock }> {
		const obj = this.getFileOrPipeObject(handle);
		if (!obj) {
			return {
				status: NtdllStatus.STATUS_INVALID_HANDLE,
				data: new Uint8Array(0),
				bytesRead: 0,
				ioStatusBlock: { status: NtdllStatus.STATUS_INVALID_HANDLE, information: 0 },
			};
		}

		if (obj.body.kind === 'namedPipe') {
			const pipe = obj.body;
			if (pipe.closed && pipe.queue.length === 0) {
				return {
					status: NtdllStatus.STATUS_PIPE_BROKEN,
					data: new Uint8Array(0),
					bytesRead: 0,
					ioStatusBlock: { status: NtdllStatus.STATUS_PIPE_BROKEN, information: 0 },
				};
			}
			if (pipe.queue.length === 0) {
				return {
					status: NtdllStatus.STATUS_PIPE_EMPTY,
					data: new Uint8Array(0),
					bytesRead: 0,
					ioStatusBlock: { status: NtdllStatus.STATUS_PIPE_EMPTY, information: 0 },
				};
			}
			const chunk = pipe.queue.shift()!;
			const data = length !== undefined && length < chunk.length ? chunk.slice(0, length) : chunk;
			if (length !== undefined && length < chunk.length && !pipe.messageMode) {
				pipe.queue.unshift(chunk.slice(length));
			}
			return {
				status: NtdllStatus.STATUS_SUCCESS,
				data,
				bytesRead: data.length,
				ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: data.length },
			};
		}

		const file = obj.body;
		if (file.isDirectory) {
			return {
				status: NtdllStatus.STATUS_FILE_IS_A_DIRECTORY,
				data: new Uint8Array(0),
				bytesRead: 0,
				ioStatusBlock: { status: NtdllStatus.STATUS_FILE_IS_A_DIRECTORY, information: 0 },
			};
		}
		if (!(await this.fs.exists(file.posixPath))) {
			return {
				status: NtdllStatus.STATUS_NO_SUCH_FILE,
				data: new Uint8Array(0),
				bytesRead: 0,
				ioStatusBlock: { status: NtdllStatus.STATUS_NO_SUCH_FILE, information: 0 },
			};
		}
		const all = await this.fs.readFileBytes(file.posixPath);
		const pos = byteOffset !== undefined ? Math.max(0, byteOffset) : file.position;
		if (pos >= all.length) {
			return {
				status: NtdllStatus.STATUS_END_OF_FILE,
				data: new Uint8Array(0),
				bytesRead: 0,
				ioStatusBlock: { status: NtdllStatus.STATUS_END_OF_FILE, information: 0 },
			};
		}
		const end = length !== undefined ? Math.min(all.length, pos + Math.max(0, length)) : all.length;
		const slice = all.slice(pos, end);
		file.position = end;
		return {
			status: NtdllStatus.STATUS_SUCCESS,
			data: slice,
			bytesRead: slice.length,
			ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: slice.length },
		};
	}

	async NtWriteFile(
		handle: NtHandle,
		data: Uint8Array | string,
		byteOffset?: number,
	): Promise<{ status: NtdllStatusCode; bytesWritten: number; ioStatusBlock: NtIoStatusBlock }> {
		const obj = this.getFileOrPipeObject(handle);
		if (!obj) {
			return {
				status: NtdllStatus.STATUS_INVALID_HANDLE,
				bytesWritten: 0,
				ioStatusBlock: { status: NtdllStatus.STATUS_INVALID_HANDLE, information: 0 },
			};
		}
		const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;

		if (obj.body.kind === 'namedPipe') {
			const pipe = obj.body;
			if (pipe.closed) {
				return {
					status: NtdllStatus.STATUS_PIPE_BROKEN,
					bytesWritten: 0,
					ioStatusBlock: { status: NtdllStatus.STATUS_PIPE_BROKEN, information: 0 },
				};
			}
			pipe.queue.push(bytes.slice());
			return {
				status: NtdllStatus.STATUS_SUCCESS,
				bytesWritten: bytes.length,
				ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: bytes.length },
			};
		}

		const file = obj.body;
		if (file.isDirectory) {
			return {
				status: NtdllStatus.STATUS_FILE_IS_A_DIRECTORY,
				bytesWritten: 0,
				ioStatusBlock: { status: NtdllStatus.STATUS_FILE_IS_A_DIRECTORY, information: 0 },
			};
		}

		let existing: Uint8Array = new Uint8Array(0);
		if (await this.fs.exists(file.posixPath)) {
			existing = await this.fs.readFileBytes(file.posixPath);
		}
		const pos = byteOffset !== undefined ? Math.max(0, byteOffset) : file.position;
		const newLen = Math.max(existing.length, pos + bytes.length);
		const merged = new Uint8Array(newLen);
		merged.set(existing, 0);
		merged.set(bytes, pos);
		await this.fs.writeFileBytes(file.posixPath, merged);
		file.position = pos + bytes.length;
		return {
			status: NtdllStatus.STATUS_SUCCESS,
			bytesWritten: bytes.length,
			ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: bytes.length },
		};
	}

	async NtClose(handle: NtHandle): Promise<NtdllStatusCode> {
		const obj = this.objectManager.getHandleObject<unknown>(this.currentPid, handle);
		if (!obj) {
			return NtdllStatus.STATUS_INVALID_HANDLE;
		}
		const body = obj.body as
			| FileObjectBody
			| NamedPipeBody
			| TimerObjectBody
			| TokenObjectBody
			| undefined;

		if (body && body.kind === 'file' && body.deleteOnClose && obj.handleCount === 1) {
			if (await this.fs.exists(body.posixPath)) {
				await this.fs.rm(body.posixPath, { recursive: false });
			}
		} else if (body && body.kind === 'timer' && obj.handleCount === 1 && body.timeoutHandle) {
			clearTimeout(body.timeoutHandle);
			body.timeoutHandle = null;
		}

		return this.objectManager.closeHandle(this.currentPid, handle);
	}

	async NtQueryInformationFile(
		handle: NtHandle,
		infoClass: FileInformationClassCode,
	): Promise<{ status: NtdllStatusCode; info?: Record<string, unknown> }> {
		const obj = this.getFileOrPipeObject(handle);
		if (!obj || obj.body.kind !== 'file') {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE };
		}
		const file = obj.body;
		if (!(await this.fs.exists(file.posixPath))) {
			return { status: NtdllStatus.STATUS_NO_SUCH_FILE };
		}
		const st = await this.fs.stat(file.posixPath);
		const fileTime = unixMsToFileTime(st.mtimeMs);

		switch (infoClass) {
			case FileInformationClass.FileBasicInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						creationTime: fileTime,
						lastAccessTime: fileTime,
						lastWriteTime: fileTime,
						changeTime: fileTime,
						fileAttributes: file.attributes,
					},
				};
			case FileInformationClass.FileStandardInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						allocationSize: alignUp(st.size, PAGE_SIZE),
						endOfFile: st.size,
						numberOfLinks: 1,
						deletePending: file.deleteOnClose,
						directory: st.isDirectory,
					},
				};
			case FileInformationClass.FileNameInformation: {
				const relName = file.winPath.replace(/^[A-Za-z]:/, '');
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						fileNameLength: relName.length * 2,
						fileName: relName,
					},
				};
			}
			case FileInformationClass.FilePositionInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { currentByteOffset: file.position },
				};
			case FileInformationClass.FileInternalInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { indexNumber: BigInt(file.inode) },
				};
			default:
				return { status: NtdllStatus.STATUS_INVALID_INFO_CLASS };
		}
	}

	async NtSetInformationFile(
		handle: NtHandle,
		infoClass: FileInformationClassCode,
		info: Record<string, unknown>,
	): Promise<{ status: NtdllStatusCode; ioStatusBlock: NtIoStatusBlock }> {
		const obj = this.getFileOrPipeObject(handle);
		if (!obj || obj.body.kind !== 'file') {
			return {
				status: NtdllStatus.STATUS_INVALID_HANDLE,
				ioStatusBlock: { status: NtdllStatus.STATUS_INVALID_HANDLE, information: 0 },
			};
		}
		const file = obj.body;

		switch (infoClass) {
			case FileInformationClass.FilePositionInformation: {
				const offset = Number(info.currentByteOffset ?? 0);
				if (!Number.isFinite(offset) || offset < 0) {
					return {
						status: NtdllStatus.STATUS_INVALID_PARAMETER,
						ioStatusBlock: { status: NtdllStatus.STATUS_INVALID_PARAMETER, information: 0 },
					};
				}
				file.position = Math.trunc(offset);
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: 0 },
				};
			}
			case FileInformationClass.FileEndOfFileInformation: {
				if (file.isDirectory) {
					return {
						status: NtdllStatus.STATUS_FILE_IS_A_DIRECTORY,
						ioStatusBlock: { status: NtdllStatus.STATUS_FILE_IS_A_DIRECTORY, information: 0 },
					};
				}
				const eof = Math.max(0, Math.trunc(Number(info.endOfFile ?? 0)));
				const existing = (await this.fs.exists(file.posixPath))
					? await this.fs.readFileBytes(file.posixPath)
					: new Uint8Array(0);
				const resized = new Uint8Array(eof);
				resized.set(existing.subarray(0, Math.min(existing.length, eof)), 0);
				await this.fs.writeFileBytes(file.posixPath, resized);
				if (file.position > eof) file.position = eof;
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: eof },
				};
			}
			case FileInformationClass.FileDispositionInformation: {
				file.deleteOnClose = Boolean(info.deleteFile ?? true);
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: 0 },
				};
			}
			case FileInformationClass.FileBasicInformation: {
				if (typeof info.fileAttributes === 'number') {
					file.attributes = info.fileAttributes;
				}
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: 0 },
				};
			}
			default:
				return {
					status: NtdllStatus.STATUS_INVALID_INFO_CLASS,
					ioStatusBlock: { status: NtdllStatus.STATUS_INVALID_INFO_CLASS, information: 0 },
				};
		}
	}

	async NtQueryDirectoryFile(
		dirHandle: NtHandle,
		options?: {
			fileNamePattern?: string;
			returnSingleEntry?: boolean;
			restartScan?: boolean;
		},
	): Promise<{
		status: NtdllStatusCode;
		entries: Array<{
			fileName: string;
			isDirectory: boolean;
			endOfFile: number;
			allocationSize: number;
			fileAttributes: number;
			lastWriteTime: bigint;
		}>;
	}> {
		const obj = this.getFileOrPipeObject(dirHandle);
		if (!obj || obj.body.kind !== 'file') {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, entries: [] };
		}
		const file = obj.body;
		if (!file.isDirectory) {
			return { status: NtdllStatus.STATUS_NOT_A_DIRECTORY, entries: [] };
		}

		if (options?.restartScan || file.dirEnumSnapshot === null) {
			const allNames = await this.fs.readdir(file.posixPath);
			const pattern = options?.fileNamePattern ?? '*';
			file.dirEnumSnapshot = allNames.filter((n) => matchNtWildcard(n, pattern));
			file.dirEnumIndex = 0;
		}

		if (file.dirEnumIndex >= file.dirEnumSnapshot.length) {
			return { status: NtdllStatus.STATUS_NO_MORE_FILES, entries: [] };
		}

		const count = options?.returnSingleEntry
			? 1
			: file.dirEnumSnapshot.length - file.dirEnumIndex;
		const slice = file.dirEnumSnapshot.slice(file.dirEnumIndex, file.dirEnumIndex + count);
		file.dirEnumIndex += slice.length;

		const entries = [];
		for (const name of slice) {
			const full = file.posixPath === '/' ? `/${name}` : `${file.posixPath}/${name}`;
			const st = await this.fs.stat(full);
			entries.push({
				fileName: name,
				isDirectory: st.isDirectory,
				endOfFile: st.size,
				allocationSize: alignUp(st.size, PAGE_SIZE),
				fileAttributes: st.isDirectory
					? FileAttributes.FILE_ATTRIBUTE_DIRECTORY
					: FileAttributes.FILE_ATTRIBUTE_ARCHIVE,
				lastWriteTime: unixMsToFileTime(st.mtimeMs),
			});
		}

		return { status: NtdllStatus.STATUS_SUCCESS, entries };
	}

	NtQueryVolumeInformationFile(
		handle: NtHandle,
		fsInfoClass: FsInformationClassCode,
	): { status: NtdllStatusCode; info?: Record<string, unknown> } {
		const obj = this.getFileOrPipeObject(handle);
		if (!obj) {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE };
		}

		switch (fsInfoClass) {
			case FsInformationClass.FileFsVolumeInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						volumeCreationTime: unixMsToFileTime(this.bootTimeMs),
						volumeSerialNumber: 0x56494245,
						volumeLabel: 'VIBEOS',
						supportsObjects: true,
					},
				};
			case FsInformationClass.FileFsSizeInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						totalAllocationUnits: 16_777_216n,
						availableAllocationUnits: 12_582_912n,
						sectorsPerAllocationUnit: 8,
						bytesPerSector: 512,
					},
				};
			case FsInformationClass.FileFsAttributeInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						fileSystemAttributes: 0x0000000f,
						maximumComponentNameLength: 255,
						fileSystemName: 'NTFS',
					},
				};
			default:
				return { status: NtdllStatus.STATUS_INVALID_INFO_CLASS };
		}
	}

	NtDeviceIoControlFile(
		handle: NtHandle,
		ioControlCode: number,
		inputBuffer?: Uint8Array,
	): { status: NtdllStatusCode; outputBuffer: Uint8Array; ioStatusBlock: NtIoStatusBlock } {
		const obj = this.getFileOrPipeObject(handle);
		if (!obj) {
			return {
				status: NtdllStatus.STATUS_INVALID_HANDLE,
				outputBuffer: new Uint8Array(0),
				ioStatusBlock: { status: NtdllStatus.STATUS_INVALID_HANDLE, information: 0 },
			};
		}
		// Echo minimal metadata for generic device IOCTLs.
		const out = inputBuffer ? inputBuffer.slice() : new Uint8Array(4);
		if (!inputBuffer) {
			new DataView(out.buffer).setUint32(0, ioControlCode >>> 0, true);
		}
		return {
			status: NtdllStatus.STATUS_SUCCESS,
			outputBuffer: out,
			ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: out.length },
		};
	}

	NtFsControlFile(
		handle: NtHandle,
		fsControlCode: number,
		inputBuffer?: Uint8Array,
	): { status: NtdllStatusCode; outputBuffer: Uint8Array; ioStatusBlock: NtIoStatusBlock } {
		const obj = this.getFileOrPipeObject(handle);
		if (!obj) {
			return {
				status: NtdllStatus.STATUS_INVALID_HANDLE,
				outputBuffer: new Uint8Array(0),
				ioStatusBlock: { status: NtdllStatus.STATUS_INVALID_HANDLE, information: 0 },
			};
		}

		if (obj.body.kind === 'namedPipe') {
			const pipe = obj.body;
			if (fsControlCode === FsControlCode.FSCTL_PIPE_LISTEN) {
				pipe.listening = true;
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					outputBuffer: new Uint8Array(0),
					ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: 0 },
				};
			}
			if (fsControlCode === FsControlCode.FSCTL_PIPE_PEEK) {
				const peek = pipe.queue[0] ? pipe.queue[0].slice() : new Uint8Array(0);
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					outputBuffer: peek,
					ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: peek.length },
				};
			}
			if (fsControlCode === FsControlCode.FSCTL_PIPE_TRANSCEIVE) {
				if (inputBuffer) pipe.queue.push(inputBuffer.slice());
				const reply = pipe.queue.shift() ?? new Uint8Array(0);
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					outputBuffer: reply,
					ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: reply.length },
				};
			}
		}

		if (obj.body.kind === 'file') {
			if (fsControlCode === FsControlCode.FSCTL_SET_SPARSE) {
				obj.body.sparse = true;
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					outputBuffer: new Uint8Array(0),
					ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: 0 },
				};
			}
			if (fsControlCode === FsControlCode.FSCTL_GET_COMPRESSION) {
				const out = new Uint8Array(2);
				new DataView(out.buffer).setUint16(0, obj.body.compressed ? 1 : 0, true);
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					outputBuffer: out,
					ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: 2 },
				};
			}
		}

		return {
			status: NtdllStatus.STATUS_SUCCESS,
			outputBuffer: new Uint8Array(0),
			ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: 0 },
		};
	}

	async NtFlushBuffersFile(handle: NtHandle): Promise<{ status: NtdllStatusCode; ioStatusBlock: NtIoStatusBlock }> {
		const obj = this.getFileOrPipeObject(handle);
		if (!obj) {
			return {
				status: NtdllStatus.STATUS_INVALID_HANDLE,
				ioStatusBlock: { status: NtdllStatus.STATUS_INVALID_HANDLE, information: 0 },
			};
		}
		return {
			status: NtdllStatus.STATUS_SUCCESS,
			ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: 0 },
		};
	}

	async NtDeleteFile(winOrNtPath: string, cwdPosix?: string): Promise<NtdllStatusCode> {
		let posixPath = this.objectManager.windowsToPosix(winOrNtPath, cwdPosix ?? this.cwdPosix);
		if (!(await this.fs.exists(posixPath))) {
			posixPath = await this.resolveCaseInsensitivePosix(posixPath);
		}
		if (!(await this.fs.exists(posixPath))) {
			return NtdllStatus.STATUS_OBJECT_NAME_NOT_FOUND;
		}
		await this.fs.rm(posixPath, { recursive: false });
		return NtdllStatus.STATUS_SUCCESS;
	}

	async NtQueryAttributesFile(
		winOrNtPath: string,
		cwdPosix?: string,
	): Promise<{
		status: NtdllStatusCode;
		info?: {
			creationTime: bigint;
			lastAccessTime: bigint;
			lastWriteTime: bigint;
			changeTime: bigint;
			fileAttributes: number;
		};
	}> {
		let posixPath = this.objectManager.windowsToPosix(winOrNtPath, cwdPosix ?? this.cwdPosix);
		if (!(await this.fs.exists(posixPath))) {
			posixPath = await this.resolveCaseInsensitivePosix(posixPath);
		}
		if (!(await this.fs.exists(posixPath))) {
			return { status: NtdllStatus.STATUS_OBJECT_NAME_NOT_FOUND };
		}
		const st = await this.fs.stat(posixPath);
		const ft = unixMsToFileTime(st.mtimeMs);
		return {
			status: NtdllStatus.STATUS_SUCCESS,
			info: {
				creationTime: ft,
				lastAccessTime: ft,
				lastWriteTime: ft,
				changeTime: ft,
				fileAttributes: st.isDirectory
					? FileAttributes.FILE_ATTRIBUTE_DIRECTORY
					: FileAttributes.FILE_ATTRIBUTE_ARCHIVE,
			},
		};
	}

	async NtQueryFullAttributesFile(
		winOrNtPath: string,
		cwdPosix?: string,
	): Promise<{
		status: NtdllStatusCode;
		info?: {
			creationTime: bigint;
			lastAccessTime: bigint;
			lastWriteTime: bigint;
			changeTime: bigint;
			allocationSize: number;
			endOfFile: number;
			fileAttributes: number;
		};
	}> {
		let posixPath = this.objectManager.windowsToPosix(winOrNtPath, cwdPosix ?? this.cwdPosix);
		if (!(await this.fs.exists(posixPath))) {
			posixPath = await this.resolveCaseInsensitivePosix(posixPath);
		}
		if (!(await this.fs.exists(posixPath))) {
			return { status: NtdllStatus.STATUS_OBJECT_NAME_NOT_FOUND };
		}
		const st = await this.fs.stat(posixPath);
		const ft = unixMsToFileTime(st.mtimeMs);
		return {
			status: NtdllStatus.STATUS_SUCCESS,
			info: {
				creationTime: ft,
				lastAccessTime: ft,
				lastWriteTime: ft,
				changeTime: ft,
				allocationSize: alignUp(st.size, PAGE_SIZE),
				endOfFile: st.size,
				fileAttributes: st.isDirectory
					? FileAttributes.FILE_ATTRIBUTE_DIRECTORY
					: FileAttributes.FILE_ATTRIBUTE_ARCHIVE,
			},
		};
	}

	NtCreateNamedPipeFile(
		pipeName: string,
		desiredAccess: number = NtAccessMask.GENERIC_READ | NtAccessMask.GENERIC_WRITE,
		options?: {
			maxInstances?: number;
			inboundQuota?: number;
			outboundQuota?: number;
			messageMode?: boolean;
		},
	): { status: NtdllStatusCode; handle: NtHandle; ioStatusBlock: NtIoStatusBlock } {
		const fullPath = this.normalizePipePath(pipeName);
		const body: NamedPipeBody = {
			kind: 'namedPipe',
			pipeName: fullPath,
			maxInstances: options?.maxInstances ?? 1,
			inboundQuota: options?.inboundQuota ?? 4096,
			outboundQuota: options?.outboundQuota ?? 4096,
			messageMode: options?.messageMode ?? false,
			listening: false,
			closed: false,
			queue: [],
		};
		const res = this.objectManager.createObject<NamedPipeBody>({
			type: 'File',
			path: fullPath,
			body,
			pid: this.currentPid,
			accessMask: desiredAccess,
			openIfExists: true,
		});
		if (res.status !== NtStatus.STATUS_SUCCESS) {
			return {
				status: res.status,
				handle: INVALID_HANDLE_VALUE,
				ioStatusBlock: { status: res.status, information: 0 },
			};
		}
		return {
			status: NtdllStatus.STATUS_SUCCESS,
			handle: res.handle,
			ioStatusBlock: { status: NtdllStatus.STATUS_SUCCESS, information: res.alreadyExisted ? 1 : 2 },
		};
	}

	// =========================================================================
	// 2. Virtual Memory & Sections
	// =========================================================================

	private findRegionContaining(proc: NtProcessState, address: number): VirtualRegion | undefined {
		for (const region of proc.regions.values()) {
			if (address >= region.baseAddress && address < region.baseAddress + region.size) {
				return region;
			}
		}
		return undefined;
	}

	NtAllocateVirtualMemory(
		processHandle: NtHandle,
		baseAddress: number,
		regionSize: number,
		allocationType: number = MemoryAllocationType.MEM_COMMIT | MemoryAllocationType.MEM_RESERVE,
		protect: number = PageProtection.PAGE_READWRITE,
	): { status: NtdllStatusCode; baseAddress: number; regionSize: number } {
		const proc = this.resolveProcessFromHandle(processHandle);
		if (!proc) {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, baseAddress: 0, regionSize: 0 };
		}
		if (regionSize <= 0) {
			return { status: NtdllStatus.STATUS_INVALID_PARAMETER, baseAddress: 0, regionSize: 0 };
		}

		const alignedSize = alignUp(regionSize, PAGE_SIZE);
		let targetBase = baseAddress > 0 ? alignDown(baseAddress, PAGE_SIZE) : 0;

		if (targetBase > 0) {
			const existing = this.findRegionContaining(proc, targetBase);
			if (existing) {
				if ((allocationType & MemoryAllocationType.MEM_COMMIT) !== 0 &&
					(allocationType & MemoryAllocationType.MEM_RESERVE) === 0) {
					existing.state = MemoryAllocationType.MEM_COMMIT;
					existing.protect = protect;
					return {
						status: NtdllStatus.STATUS_SUCCESS,
						baseAddress: existing.baseAddress,
						regionSize: existing.size,
					};
				}
				return { status: NtdllStatus.STATUS_CONFLICTING_ADDRESSES, baseAddress: 0, regionSize: 0 };
			}
		} else {
			targetBase = alignUp(proc.nextAllocBase, ALLOCATION_GRANULARITY);
			while (this.findRegionContaining(proc, targetBase)) {
				targetBase += ALLOCATION_GRANULARITY;
			}
			proc.nextAllocBase = alignUp(targetBase + alignedSize, ALLOCATION_GRANULARITY);
		}

		const state =
			(allocationType & MemoryAllocationType.MEM_COMMIT) !== 0
				? MemoryAllocationType.MEM_COMMIT
				: MemoryAllocationType.MEM_RESERVE;

		proc.regions.set(targetBase, {
			baseAddress: targetBase,
			allocationBase: targetBase,
			size: alignedSize,
			state,
			protect,
			allocationProtect: protect,
			type: MemoryAllocationType.MEM_PRIVATE,
			buffer: new Uint8Array(alignedSize),
		});

		return {
			status: NtdllStatus.STATUS_SUCCESS,
			baseAddress: targetBase,
			regionSize: alignedSize,
		};
	}

	NtFreeVirtualMemory(
		processHandle: NtHandle,
		baseAddress: number,
		regionSize = 0,
		freeType: number = MemoryAllocationType.MEM_RELEASE,
	): { status: NtdllStatusCode; baseAddress: number; regionSize: number } {
		const proc = this.resolveProcessFromHandle(processHandle);
		if (!proc) {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, baseAddress: 0, regionSize: 0 };
		}
		const region = this.findRegionContaining(proc, baseAddress);
		if (!region) {
			return { status: NtdllStatus.STATUS_MEMORY_NOT_ALLOCATED, baseAddress: 0, regionSize: 0 };
		}

		if ((freeType & MemoryAllocationType.MEM_RELEASE) !== 0) {
			proc.regions.delete(region.baseAddress);
			return {
				status: NtdllStatus.STATUS_SUCCESS,
				baseAddress: region.baseAddress,
				regionSize: region.size,
			};
		}

		if ((freeType & MemoryAllocationType.MEM_DECOMMIT) !== 0) {
			region.state = MemoryAllocationType.MEM_RESERVE;
			region.buffer.fill(0);
			return {
				status: NtdllStatus.STATUS_SUCCESS,
				baseAddress: region.baseAddress,
				regionSize: regionSize > 0 ? alignUp(regionSize, PAGE_SIZE) : region.size,
			};
		}

		return { status: NtdllStatus.STATUS_INVALID_PARAMETER, baseAddress: 0, regionSize: 0 };
	}

	NtProtectVirtualMemory(
		processHandle: NtHandle,
		baseAddress: number,
		regionSize: number,
		newProtect: number,
	): { status: NtdllStatusCode; baseAddress: number; regionSize: number; oldProtect: number } {
		const proc = this.resolveProcessFromHandle(processHandle);
		if (!proc) {
			return {
				status: NtdllStatus.STATUS_INVALID_HANDLE,
				baseAddress: 0,
				regionSize: 0,
				oldProtect: 0,
			};
		}
		const region = this.findRegionContaining(proc, baseAddress);
		if (!region) {
			return {
				status: NtdllStatus.STATUS_MEMORY_NOT_ALLOCATED,
				baseAddress: 0,
				regionSize: 0,
				oldProtect: 0,
			};
		}
		const oldProtect = region.protect;
		region.protect = newProtect;
		return {
			status: NtdllStatus.STATUS_SUCCESS,
			baseAddress: region.baseAddress,
			regionSize: Math.max(regionSize, region.size),
			oldProtect,
		};
	}

	NtQueryVirtualMemory(
		processHandle: NtHandle,
		baseAddress: number,
		infoClass: MemoryInformationClassCode = MemoryInformationClass.MemoryBasicInformation,
	): { status: NtdllStatusCode; info?: Record<string, unknown> } {
		const proc = this.resolveProcessFromHandle(processHandle);
		if (!proc) {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE };
		}
		const region = this.findRegionContaining(proc, baseAddress);

		if (infoClass === MemoryInformationClass.MemoryBasicInformation) {
			if (!region) {
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						baseAddress: alignDown(baseAddress, PAGE_SIZE),
						allocationBase: 0,
						allocationProtect: 0,
						regionSize: PAGE_SIZE,
						state: MemoryAllocationType.MEM_FREE,
						protect: PageProtection.PAGE_NOACCESS,
						type: 0,
					},
				};
			}
			return {
				status: NtdllStatus.STATUS_SUCCESS,
				info: {
					baseAddress: region.baseAddress,
					allocationBase: region.allocationBase,
					allocationProtect: region.allocationProtect,
					regionSize: region.size,
					state: region.state,
					protect: region.protect,
					type: region.type,
				},
			};
		}

		if (infoClass === MemoryInformationClass.MemorySectionName) {
			if (!region || !region.sectionName) {
				return { status: NtdllStatus.STATUS_OBJECT_NAME_NOT_FOUND };
			}
			return {
				status: NtdllStatus.STATUS_SUCCESS,
				info: { sectionFileName: region.sectionName },
			};
		}

		return { status: NtdllStatus.STATUS_INVALID_INFO_CLASS };
	}

	NtReadVirtualMemory(
		processHandle: NtHandle,
		baseAddress: number,
		numberOfBytesToRead: number,
	): { status: NtdllStatusCode; data: Uint8Array; bytesRead: number } {
		const proc = this.resolveProcessFromHandle(processHandle);
		if (!proc) {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, data: new Uint8Array(0), bytesRead: 0 };
		}
		const region = this.findRegionContaining(proc, baseAddress);
		if (!region || region.state !== MemoryAllocationType.MEM_COMMIT) {
			return { status: NtdllStatus.STATUS_ACCESS_DENIED, data: new Uint8Array(0), bytesRead: 0 };
		}
		if (region.protect === PageProtection.PAGE_NOACCESS) {
			return { status: NtdllStatus.STATUS_ACCESS_DENIED, data: new Uint8Array(0), bytesRead: 0 };
		}
		const offset = baseAddress - region.baseAddress;
		const available = Math.min(numberOfBytesToRead, region.buffer.length - offset);
		const data = region.buffer.slice(offset, offset + available);
		return { status: NtdllStatus.STATUS_SUCCESS, data, bytesRead: data.length };
	}

	NtWriteVirtualMemory(
		processHandle: NtHandle,
		baseAddress: number,
		buffer: Uint8Array,
	): { status: NtdllStatusCode; bytesWritten: number } {
		const proc = this.resolveProcessFromHandle(processHandle);
		if (!proc) {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, bytesWritten: 0 };
		}
		const region = this.findRegionContaining(proc, baseAddress);
		if (!region || region.state !== MemoryAllocationType.MEM_COMMIT) {
			return { status: NtdllStatus.STATUS_ACCESS_DENIED, bytesWritten: 0 };
		}
		if (
			region.protect === PageProtection.PAGE_NOACCESS ||
			region.protect === PageProtection.PAGE_READONLY
		) {
			return { status: NtdllStatus.STATUS_ACCESS_DENIED, bytesWritten: 0 };
		}
		const offset = baseAddress - region.baseAddress;
		const toWrite = Math.min(buffer.length, region.buffer.length - offset);
		region.buffer.set(buffer.subarray(0, toWrite), offset);
		return { status: NtdllStatus.STATUS_SUCCESS, bytesWritten: toWrite };
	}

	async NtCreateSection(
		desiredAccess: number = NtAccessMask.GENERIC_ALL,
		objectAttributes?: NtObjectAttributesInput | string,
		maximumSize = PAGE_SIZE,
		sectionPageProtection: number = PageProtection.PAGE_READWRITE,
		allocationAttributes: number = MemoryAllocationType.MEM_COMMIT,
		fileHandle: NtHandle | null = null,
	): Promise<{ status: NtdllStatusCode; sectionHandle: NtHandle }> {
		let backingPosixPath: string | null = null;
		let initialData: Uint8Array | null = null;

		if (fileHandle !== null && fileHandle !== 0 && fileHandle !== INVALID_HANDLE_VALUE) {
			const fileObj = this.getFileOrPipeObject(fileHandle);
			if (!fileObj || fileObj.body.kind !== 'file' || fileObj.body.isDirectory) {
				return { status: NtdllStatus.STATUS_INVALID_HANDLE, sectionHandle: INVALID_HANDLE_VALUE };
			}
			backingPosixPath = fileObj.body.posixPath;
			if (await this.fs.exists(backingPosixPath)) {
				initialData = await this.fs.readFileBytes(backingPosixPath);
			}
		}

		const effectiveSize = alignUp(Math.max(maximumSize, initialData?.length ?? PAGE_SIZE), PAGE_SIZE);
		const buffer = new Uint8Array(effectiveSize);
		if (initialData) {
			buffer.set(initialData.subarray(0, effectiveSize), 0);
		}

		const ntPath = this.resolveObjectPath(objectAttributes);
		const body: SectionObjectBody = {
			kind: 'section',
			ntTypeName: 'Section',
			maximumSize: effectiveSize,
			pageProtection: sectionPageProtection,
			allocationAttributes,
			fileHandle,
			backingPosixPath,
			buffer,
		};

		const attrs =
			typeof objectAttributes === 'object' && objectAttributes?.attributes !== undefined
				? objectAttributes.attributes
				: NtObjectAttributes.OBJ_CASE_INSENSITIVE;

		const created = this.objectManager.createObject<SectionObjectBody>({
			type: 'Section',
			path: ntPath,
			body,
			pid: this.currentPid,
			accessMask: desiredAccess,
			attributes: attrs,
		});

		if (created.status !== NtStatus.STATUS_SUCCESS) {
			return { status: created.status, sectionHandle: INVALID_HANDLE_VALUE };
		}
		return {
			status: created.alreadyExisted
				? NtdllStatus.STATUS_OBJECT_NAME_EXISTS
				: NtdllStatus.STATUS_SUCCESS,
			sectionHandle: created.handle,
		};
	}

	NtOpenSection(
		desiredAccess: number,
		objectAttributes: NtObjectAttributesInput | string,
	): { status: NtdllStatusCode; sectionHandle: NtHandle } {
		const ntPath = this.resolveObjectPath(objectAttributes);
		if (!ntPath) {
			return { status: NtdllStatus.STATUS_OBJECT_NAME_INVALID, sectionHandle: INVALID_HANDLE_VALUE };
		}
		const opened = this.objectManager.openObject<SectionObjectBody>(ntPath, {
			expectedType: 'Section',
			pid: this.currentPid,
			accessMask: desiredAccess,
		});
		return { status: opened.status, sectionHandle: opened.handle };
	}

	NtMapViewOfSection(
		sectionHandle: NtHandle,
		processHandle: NtHandle = CURRENT_PROCESS_HANDLE,
		baseAddress = 0,
		sectionOffset = 0,
		viewSize = 0,
		protect: number = PageProtection.PAGE_READWRITE,
	): { status: NtdllStatusCode; baseAddress: number; viewSize: number } {
		const proc = this.resolveProcessFromHandle(processHandle);
		if (!proc) {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, baseAddress: 0, viewSize: 0 };
		}
		const secObj = this.objectManager.getHandleObject<SectionObjectBody>(
			this.currentPid,
			sectionHandle,
			'Section',
		);
		if (!secObj || secObj.body?.kind !== 'section') {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, baseAddress: 0, viewSize: 0 };
		}

		const sec = secObj.body;
		const offset = Math.max(0, sectionOffset);
		if (offset >= sec.buffer.length) {
			return { status: NtdllStatus.STATUS_INVALID_PARAMETER, baseAddress: 0, viewSize: 0 };
		}
		const size =
			viewSize > 0
				? Math.min(alignUp(viewSize, PAGE_SIZE), sec.buffer.length - offset)
				: sec.buffer.length - offset;

		let targetBase = baseAddress > 0 ? alignDown(baseAddress, PAGE_SIZE) : 0;
		if (targetBase > 0) {
			if (this.findRegionContaining(proc, targetBase)) {
				return { status: NtdllStatus.STATUS_CONFLICTING_ADDRESSES, baseAddress: 0, viewSize: 0 };
			}
		} else {
			targetBase = alignUp(proc.nextAllocBase, ALLOCATION_GRANULARITY);
			while (this.findRegionContaining(proc, targetBase)) {
				targetBase += ALLOCATION_GRANULARITY;
			}
			proc.nextAllocBase = alignUp(targetBase + size, ALLOCATION_GRANULARITY);
		}

		// Share the underlying ArrayBuffer slice so writes across views stay coherent.
		const sharedView = sec.buffer.subarray(offset, offset + size);
		proc.regions.set(targetBase, {
			baseAddress: targetBase,
			allocationBase: targetBase,
			size,
			state: MemoryAllocationType.MEM_COMMIT,
			protect,
			allocationProtect: sec.pageProtection,
			type: MemoryAllocationType.MEM_MAPPED,
			buffer: sharedView,
			sectionHandle,
			sectionOffset: offset,
			sectionName: secObj.fullPath ?? sec.backingPosixPath ?? undefined,
		});

		return { status: NtdllStatus.STATUS_SUCCESS, baseAddress: targetBase, viewSize: size };
	}

	async NtUnmapViewOfSection(
		processHandle: NtHandle,
		baseAddress: number,
	): Promise<NtdllStatusCode> {
		const proc = this.resolveProcessFromHandle(processHandle);
		if (!proc) return NtdllStatus.STATUS_INVALID_HANDLE;
		const region = this.findRegionContaining(proc, baseAddress);
		if (!region || region.type !== MemoryAllocationType.MEM_MAPPED) {
			return NtdllStatus.STATUS_MEMORY_NOT_ALLOCATED;
		}
		if (region.sectionHandle !== undefined) {
			const secObj = this.objectManager.getHandleObject<SectionObjectBody>(
				this.currentPid,
				region.sectionHandle,
				'Section',
			);
			if (secObj?.body?.backingPosixPath) {
				await this.fs.writeFileBytes(secObj.body.backingPosixPath, secObj.body.buffer);
			}
		}
		proc.regions.delete(region.baseAddress);
		return NtdllStatus.STATUS_SUCCESS;
	}

	// =========================================================================
	// 3. Registry
	// =========================================================================

	private triggerRegistryWatchers(changedKeyPath: string): void {
		const parsed = normalizeRegistryPath(changedKeyPath);
		const normalized = parsed
			? `${parsed.hive}\\${parsed.segments.join('\\')}`.toLowerCase()
			: changedKeyPath.toLowerCase();

		for (const watcher of this.registryWatchers) {
			if (watcher.triggered) continue;
			const matches =
				normalized === watcher.keyPathLower ||
				(watcher.watchTree && normalized.startsWith(`${watcher.keyPathLower}\\`));
			if (matches) {
				watcher.triggered = true;
				const ev = this.objectManager.getHandleObject<EventObjectBody>(
					watcher.pid,
					watcher.eventHandle,
					'Event',
				);
				if (ev && ev.body?.kind === 'event') {
					ev.body.signaled = true;
				}
				watcher.onChange?.(changedKeyPath);
			}
		}
	}

	NtCreateKey(
		desiredAccess: number,
		objectAttributes: NtObjectAttributesInput | string,
	): { status: NtdllStatusCode; keyHandle: NtHandle; disposition: number } {
		const keyPath = this.resolveKeyPath(objectAttributes);
		if (!keyPath || !normalizeRegistryPath(keyPath)) {
			return {
				status: NtdllStatus.STATUS_OBJECT_NAME_INVALID,
				keyHandle: INVALID_HANDLE_VALUE,
				disposition: 0,
			};
		}
		const created = this.registry.createKey(keyPath);
		if (!created) {
			return {
				status: NtdllStatus.STATUS_OBJECT_PATH_NOT_FOUND,
				keyHandle: INVALID_HANDLE_VALUE,
				disposition: 0,
			};
		}
		const obj = this.objectManager.createObject<KeyObjectBody>({
			type: 'Key',
			body: { kind: 'key', keyPath, accessMask: desiredAccess },
			pid: this.currentPid,
			accessMask: desiredAccess,
		});
		if (created.created) {
			this.triggerRegistryWatchers(keyPath);
		}
		return {
			status: NtdllStatus.STATUS_SUCCESS,
			keyHandle: obj.handle,
			disposition: created.created
				? KeyDisposition.REG_CREATED_NEW_KEY
				: KeyDisposition.REG_OPENED_EXISTING_KEY,
		};
	}

	NtOpenKey(
		desiredAccess: number,
		objectAttributes: NtObjectAttributesInput | string,
	): { status: NtdllStatusCode; keyHandle: NtHandle } {
		const keyPath = this.resolveKeyPath(objectAttributes);
		if (!keyPath || !normalizeRegistryPath(keyPath)) {
			return { status: NtdllStatus.STATUS_OBJECT_NAME_INVALID, keyHandle: INVALID_HANDLE_VALUE };
		}
		if (!this.registry.hasKey(keyPath)) {
			return { status: NtdllStatus.STATUS_OBJECT_NAME_NOT_FOUND, keyHandle: INVALID_HANDLE_VALUE };
		}
		const obj = this.objectManager.createObject<KeyObjectBody>({
			type: 'Key',
			body: { kind: 'key', keyPath, accessMask: desiredAccess },
			pid: this.currentPid,
			accessMask: desiredAccess,
		});
		return { status: NtdllStatus.STATUS_SUCCESS, keyHandle: obj.handle };
	}

	NtOpenKeyEx(
		desiredAccess: number,
		objectAttributes: NtObjectAttributesInput | string,
		_openOptions = 0,
	): { status: NtdllStatusCode; keyHandle: NtHandle } {
		return this.NtOpenKey(desiredAccess, objectAttributes);
	}

	NtQueryValueKey(
		keyHandle: NtHandle,
		valueName: string,
		infoClass: KeyValueInformationClassCode = KeyValueInformationClass.KeyValuePartialInformation,
	): { status: NtdllStatusCode; info?: Record<string, unknown>; value?: RegValue } {
		const obj = this.objectManager.getHandleObject<KeyObjectBody>(this.currentPid, keyHandle, 'Key');
		if (!obj || obj.body?.kind !== 'key') {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE };
		}
		const val = this.registry.queryValue(obj.body.keyPath, valueName);
		if (!val) {
			return { status: NtdllStatus.STATUS_OBJECT_NAME_NOT_FOUND };
		}

		switch (infoClass) {
			case KeyValueInformationClass.KeyValueBasicInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					value: val,
					info: { type: val.type, name: valueName },
				};
			case KeyValueInformationClass.KeyValueFullInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					value: val,
					info: { type: val.type, name: valueName, data: val.data },
				};
			case KeyValueInformationClass.KeyValuePartialInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					value: val,
					info: { type: val.type, data: val.data },
				};
			default:
				return { status: NtdllStatus.STATUS_INVALID_INFO_CLASS };
		}
	}

	NtSetValueKey(
		keyHandle: NtHandle,
		valueName: string,
		value: RegValue,
	): NtdllStatusCode {
		const obj = this.objectManager.getHandleObject<KeyObjectBody>(this.currentPid, keyHandle, 'Key');
		if (!obj || obj.body?.kind !== 'key') {
			return NtdllStatus.STATUS_INVALID_HANDLE;
		}
		if (!this.registry.setValue(obj.body.keyPath, valueName, value)) {
			return NtdllStatus.STATUS_UNSUCCESSFUL;
		}
		this.triggerRegistryWatchers(obj.body.keyPath);
		return NtdllStatus.STATUS_SUCCESS;
	}

	NtDeleteValueKey(keyHandle: NtHandle, valueName: string): NtdllStatusCode {
		const obj = this.objectManager.getHandleObject<KeyObjectBody>(this.currentPid, keyHandle, 'Key');
		if (!obj || obj.body?.kind !== 'key') {
			return NtdllStatus.STATUS_INVALID_HANDLE;
		}
		if (!this.registry.deleteValue(obj.body.keyPath, valueName)) {
			return NtdllStatus.STATUS_OBJECT_NAME_NOT_FOUND;
		}
		this.triggerRegistryWatchers(obj.body.keyPath);
		return NtdllStatus.STATUS_SUCCESS;
	}

	NtDeleteKey(keyHandle: NtHandle): NtdllStatusCode {
		const obj = this.objectManager.getHandleObject<KeyObjectBody>(this.currentPid, keyHandle, 'Key');
		if (!obj || obj.body?.kind !== 'key') {
			return NtdllStatus.STATUS_INVALID_HANDLE;
		}
		if (!this.registry.deleteKey(obj.body.keyPath)) {
			return NtdllStatus.STATUS_OBJECT_NAME_NOT_FOUND;
		}
		this.triggerRegistryWatchers(obj.body.keyPath);
		return NtdllStatus.STATUS_SUCCESS;
	}

	NtEnumerateKey(
		keyHandle: NtHandle,
		index: number,
		infoClass: KeyInformationClassCode = KeyInformationClass.KeyBasicInformation,
	): { status: NtdllStatusCode; info?: Record<string, unknown> } {
		const obj = this.objectManager.getHandleObject<KeyObjectBody>(this.currentPid, keyHandle, 'Key');
		if (!obj || obj.body?.kind !== 'key') {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE };
		}
		const subkeys = this.registry.enumSubKeys(obj.body.keyPath);
		if (!subkeys) return { status: NtdllStatus.STATUS_KEY_DELETED };
		if (index < 0 || index >= subkeys.length) {
			return { status: NtdllStatus.STATUS_NO_MORE_ENTRIES };
		}
		const name = subkeys[index];
		const childPath = `${obj.body.keyPath}\\${name}`;
		const childSubs = this.registry.enumSubKeys(childPath) ?? [];
		const childVals = this.registry.enumValues(childPath) ?? [];
		const now = unixMsToFileTime(Date.now());

		switch (infoClass) {
			case KeyInformationClass.KeyBasicInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { lastWriteTime: now, name },
				};
			case KeyInformationClass.KeyNodeInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { lastWriteTime: now, name, className: '' },
				};
			case KeyInformationClass.KeyFullInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						lastWriteTime: now,
						subKeys: childSubs.length,
						values: childVals.length,
						name,
					},
				};
			default:
				return { status: NtdllStatus.STATUS_INVALID_INFO_CLASS };
		}
	}

	NtEnumerateValueKey(
		keyHandle: NtHandle,
		index: number,
		infoClass: KeyValueInformationClassCode = KeyValueInformationClass.KeyValueFullInformation,
	): { status: NtdllStatusCode; info?: Record<string, unknown> } {
		const obj = this.objectManager.getHandleObject<KeyObjectBody>(this.currentPid, keyHandle, 'Key');
		if (!obj || obj.body?.kind !== 'key') {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE };
		}
		const values = this.registry.enumValues(obj.body.keyPath);
		if (!values) return { status: NtdllStatus.STATUS_KEY_DELETED };
		if (index < 0 || index >= values.length) {
			return { status: NtdllStatus.STATUS_NO_MORE_ENTRIES };
		}
		const entry = values[index];
		switch (infoClass) {
			case KeyValueInformationClass.KeyValueBasicInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { type: entry.value.type, name: entry.name },
				};
			case KeyValueInformationClass.KeyValuePartialInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { type: entry.value.type, data: entry.value.data },
				};
			case KeyValueInformationClass.KeyValueFullInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { type: entry.value.type, name: entry.name, data: entry.value.data },
				};
			default:
				return { status: NtdllStatus.STATUS_INVALID_INFO_CLASS };
		}
	}

	NtQueryKey(
		keyHandle: NtHandle,
		infoClass: KeyInformationClassCode = KeyInformationClass.KeyFullInformation,
	): { status: NtdllStatusCode; info?: Record<string, unknown> } {
		const obj = this.objectManager.getHandleObject<KeyObjectBody>(this.currentPid, keyHandle, 'Key');
		if (!obj || obj.body?.kind !== 'key') {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE };
		}
		const subkeys = this.registry.enumSubKeys(obj.body.keyPath);
		const values = this.registry.enumValues(obj.body.keyPath);
		if (!subkeys || !values) {
			return { status: NtdllStatus.STATUS_KEY_DELETED };
		}
		const now = unixMsToFileTime(Date.now());
		const parts = obj.body.keyPath.split('\\').filter(Boolean);
		const leafName = parts[parts.length - 1] ?? obj.body.keyPath;

		switch (infoClass) {
			case KeyInformationClass.KeyBasicInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { lastWriteTime: now, name: leafName },
				};
			case KeyInformationClass.KeyNodeInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { lastWriteTime: now, name: leafName, className: '' },
				};
			case KeyInformationClass.KeyFullInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						lastWriteTime: now,
						subKeys: subkeys.length,
						values: values.length,
					},
				};
			case KeyInformationClass.KeyNameInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { name: obj.body.keyPath },
				};
			default:
				return { status: NtdllStatus.STATUS_INVALID_INFO_CLASS };
		}
	}

	async NtFlushKey(keyHandle: NtHandle): Promise<NtdllStatusCode> {
		const obj = this.objectManager.getHandleObject<KeyObjectBody>(this.currentPid, keyHandle, 'Key');
		if (!obj || obj.body?.kind !== 'key') {
			return NtdllStatus.STATUS_INVALID_HANDLE;
		}
		await this.registry.save(this.fs, true);
		return NtdllStatus.STATUS_SUCCESS;
	}

	NtNotifyChangeKey(
		keyHandle: NtHandle,
		eventHandle: NtHandle,
		completionFilter = 0x0f,
		watchTree = true,
		onChange?: (changedKey: string) => void,
	): NtdllStatusCode {
		const obj = this.objectManager.getHandleObject<KeyObjectBody>(this.currentPid, keyHandle, 'Key');
		if (!obj || obj.body?.kind !== 'key') {
			return NtdllStatus.STATUS_INVALID_HANDLE;
		}
		const parsed = normalizeRegistryPath(obj.body.keyPath);
		if (!parsed) return NtdllStatus.STATUS_INVALID_HANDLE;

		const keyPathLower = `${parsed.hive}\\${parsed.segments.join('\\')}`.toLowerCase();
		this.registryWatchers.push({
			keyPathLower,
			watchTree,
			completionFilter,
			eventHandle,
			pid: this.currentPid,
			triggered: false,
			onChange,
		});
		return NtdllStatus.STATUS_PENDING;
	}

	// =========================================================================
	// 4. Sync & Object Manager
	// =========================================================================

	NtCreateEvent(
		desiredAccess: number = NtAccessMask.GENERIC_ALL,
		objectAttributes?: NtObjectAttributesInput | string,
		eventType: EventTypeCode = EventType.NotificationEvent,
		initialState = false,
	): { status: NtdllStatusCode; eventHandle: NtHandle } {
		const ntPath = this.resolveObjectPath(objectAttributes);
		const created = this.objectManager.createObject<EventObjectBody>({
			type: 'Event',
			path: ntPath,
			body: { kind: 'event', ntTypeName: 'Event', eventType, signaled: initialState },
			pid: this.currentPid,
			accessMask: desiredAccess,
			openIfExists: true,
		});
		if (created.status !== NtStatus.STATUS_SUCCESS) {
			return { status: created.status, eventHandle: INVALID_HANDLE_VALUE };
		}
		return {
			status: created.alreadyExisted
				? NtdllStatus.STATUS_OBJECT_NAME_EXISTS
				: NtdllStatus.STATUS_SUCCESS,
			eventHandle: created.handle,
		};
	}

	NtOpenEvent(
		desiredAccess: number,
		objectAttributes: NtObjectAttributesInput | string,
	): { status: NtdllStatusCode; eventHandle: NtHandle } {
		const ntPath = this.resolveObjectPath(objectAttributes);
		if (!ntPath) {
			return { status: NtdllStatus.STATUS_OBJECT_NAME_INVALID, eventHandle: INVALID_HANDLE_VALUE };
		}
		const opened = this.objectManager.openObject<EventObjectBody>(ntPath, {
			expectedType: 'Event',
			pid: this.currentPid,
			accessMask: desiredAccess,
		});
		return { status: opened.status, eventHandle: opened.handle };
	}

	NtSetEvent(eventHandle: NtHandle): { status: NtdllStatusCode; previousState: number } {
		const obj = this.objectManager.getHandleObject<EventObjectBody>(this.currentPid, eventHandle, 'Event');
		if (!obj || obj.body?.kind !== 'event') {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, previousState: 0 };
		}
		const prev = obj.body.signaled ? 1 : 0;
		obj.body.signaled = true;
		return { status: NtdllStatus.STATUS_SUCCESS, previousState: prev };
	}

	NtResetEvent(eventHandle: NtHandle): { status: NtdllStatusCode; previousState: number } {
		const obj = this.objectManager.getHandleObject<EventObjectBody>(this.currentPid, eventHandle, 'Event');
		if (!obj || obj.body?.kind !== 'event') {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, previousState: 0 };
		}
		const prev = obj.body.signaled ? 1 : 0;
		obj.body.signaled = false;
		return { status: NtdllStatus.STATUS_SUCCESS, previousState: prev };
	}

	NtPulseEvent(eventHandle: NtHandle): { status: NtdllStatusCode; previousState: number } {
		const obj = this.objectManager.getHandleObject<EventObjectBody>(this.currentPid, eventHandle, 'Event');
		if (!obj || obj.body?.kind !== 'event') {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, previousState: 0 };
		}
		const prev = obj.body.signaled ? 1 : 0;
		obj.body.signaled = false;
		return { status: NtdllStatus.STATUS_SUCCESS, previousState: prev };
	}

	NtClearEvent(eventHandle: NtHandle): NtdllStatusCode {
		return this.NtResetEvent(eventHandle).status;
	}

	NtQueryEvent(
		eventHandle: NtHandle,
	): { status: NtdllStatusCode; info?: { eventType: EventTypeCode; eventState: number } } {
		const obj = this.objectManager.getHandleObject<EventObjectBody>(this.currentPid, eventHandle, 'Event');
		if (!obj || obj.body?.kind !== 'event') {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE };
		}
		return {
			status: NtdllStatus.STATUS_SUCCESS,
			info: {
				eventType: obj.body.eventType,
				eventState: obj.body.signaled ? 1 : 0,
			},
		};
	}

	NtCreateMutant(
		desiredAccess: number = NtAccessMask.GENERIC_ALL,
		objectAttributes?: NtObjectAttributesInput | string,
		initialOwner = false,
	): { status: NtdllStatusCode; mutantHandle: NtHandle } {
		const ntPath = this.resolveObjectPath(objectAttributes);
		const created = this.objectManager.createObject<MutantObjectBody>({
			type: 'Mutant',
			path: ntPath,
			body: {
				kind: 'mutant',
				ntTypeName: 'Mutant',
				ownerTid: initialOwner ? this.currentTid : null,
				holdCount: initialOwner ? 1 : 0,
				abandoned: false,
			},
			pid: this.currentPid,
			accessMask: desiredAccess,
			openIfExists: true,
		});
		if (created.status !== NtStatus.STATUS_SUCCESS) {
			return { status: created.status, mutantHandle: INVALID_HANDLE_VALUE };
		}
		return {
			status: created.alreadyExisted
				? NtdllStatus.STATUS_OBJECT_NAME_EXISTS
				: NtdllStatus.STATUS_SUCCESS,
			mutantHandle: created.handle,
		};
	}

	NtOpenMutant(
		desiredAccess: number,
		objectAttributes: NtObjectAttributesInput | string,
	): { status: NtdllStatusCode; mutantHandle: NtHandle } {
		const ntPath = this.resolveObjectPath(objectAttributes);
		if (!ntPath) {
			return { status: NtdllStatus.STATUS_OBJECT_NAME_INVALID, mutantHandle: INVALID_HANDLE_VALUE };
		}
		const opened = this.objectManager.openObject<MutantObjectBody>(ntPath, {
			expectedType: 'Mutant',
			pid: this.currentPid,
			accessMask: desiredAccess,
		});
		return { status: opened.status, mutantHandle: opened.handle };
	}

	NtReleaseMutant(mutantHandle: NtHandle): { status: NtdllStatusCode; previousCount: number } {
		const obj = this.objectManager.getHandleObject<MutantObjectBody>(
			this.currentPid,
			mutantHandle,
			'Mutant',
		);
		if (!obj || obj.body?.kind !== 'mutant') {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, previousCount: 0 };
		}
		const m = obj.body;
		if (m.ownerTid !== this.currentTid || m.holdCount <= 0) {
			return { status: NtdllStatus.STATUS_MUTANT_NOT_OWNED, previousCount: 0 };
		}
		const prev = m.holdCount;
		m.holdCount -= 1;
		if (m.holdCount === 0) {
			m.ownerTid = null;
		}
		return { status: NtdllStatus.STATUS_SUCCESS, previousCount: prev };
	}

	NtCreateSemaphore(
		desiredAccess: number = NtAccessMask.GENERIC_ALL,
		objectAttributes?: NtObjectAttributesInput | string,
		initialCount = 0,
		maximumCount = 1,
	): { status: NtdllStatusCode; semaphoreHandle: NtHandle } {
		if (maximumCount <= 0 || initialCount < 0 || initialCount > maximumCount) {
			return { status: NtdllStatus.STATUS_INVALID_PARAMETER, semaphoreHandle: INVALID_HANDLE_VALUE };
		}
		const ntPath = this.resolveObjectPath(objectAttributes);
		const created = this.objectManager.createObject<SemaphoreObjectBody>({
			type: 'Semaphore',
			path: ntPath,
			body: {
				kind: 'semaphore',
				ntTypeName: 'Semaphore',
				count: initialCount,
				maximumCount,
			},
			pid: this.currentPid,
			accessMask: desiredAccess,
			openIfExists: true,
		});
		if (created.status !== NtStatus.STATUS_SUCCESS) {
			return { status: created.status, semaphoreHandle: INVALID_HANDLE_VALUE };
		}
		return {
			status: created.alreadyExisted
				? NtdllStatus.STATUS_OBJECT_NAME_EXISTS
				: NtdllStatus.STATUS_SUCCESS,
			semaphoreHandle: created.handle,
		};
	}

	NtOpenSemaphore(
		desiredAccess: number,
		objectAttributes: NtObjectAttributesInput | string,
	): { status: NtdllStatusCode; semaphoreHandle: NtHandle } {
		const ntPath = this.resolveObjectPath(objectAttributes);
		if (!ntPath) {
			return { status: NtdllStatus.STATUS_OBJECT_NAME_INVALID, semaphoreHandle: INVALID_HANDLE_VALUE };
		}
		const opened = this.objectManager.openObject<SemaphoreObjectBody>(ntPath, {
			expectedType: 'Semaphore',
			pid: this.currentPid,
			accessMask: desiredAccess,
		});
		return { status: opened.status, semaphoreHandle: opened.handle };
	}

	NtReleaseSemaphore(
		semaphoreHandle: NtHandle,
		releaseCount = 1,
	): { status: NtdllStatusCode; previousCount: number } {
		const obj = this.objectManager.getHandleObject<SemaphoreObjectBody>(
			this.currentPid,
			semaphoreHandle,
			'Semaphore',
		);
		if (!obj || obj.body?.kind !== 'semaphore') {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, previousCount: 0 };
		}
		if (releaseCount <= 0) {
			return { status: NtdllStatus.STATUS_INVALID_PARAMETER, previousCount: obj.body.count };
		}
		const prev = obj.body.count;
		if (prev + releaseCount > obj.body.maximumCount) {
			return { status: NtdllStatus.STATUS_SEMAPHORE_LIMIT_EXCEEDED, previousCount: prev };
		}
		obj.body.count = prev + releaseCount;
		return { status: NtdllStatus.STATUS_SUCCESS, previousCount: prev };
	}

	NtCreateTimer(
		desiredAccess: number = NtAccessMask.GENERIC_ALL,
		objectAttributes?: NtObjectAttributesInput | string,
		timerType: TimerTypeCode = TimerType.NotificationTimer,
	): { status: NtdllStatusCode; timerHandle: NtHandle } {
		const ntPath = this.resolveObjectPath(objectAttributes);
		const created = this.objectManager.createObject<TimerObjectBody>({
			type: 'Event',
			path: ntPath,
			body: {
				kind: 'timer',
				ntTypeName: 'Timer',
				timerType,
				signaled: false,
				dueTimeMs: null,
				periodMs: 0,
				timeoutHandle: null,
			},
			pid: this.currentPid,
			accessMask: desiredAccess,
			openIfExists: true,
		});
		if (created.status !== NtStatus.STATUS_SUCCESS) {
			return { status: created.status, timerHandle: INVALID_HANDLE_VALUE };
		}
		return {
			status: created.alreadyExisted
				? NtdllStatus.STATUS_OBJECT_NAME_EXISTS
				: NtdllStatus.STATUS_SUCCESS,
			timerHandle: created.handle,
		};
	}

	NtSetTimer(
		timerHandle: NtHandle,
		dueTimeMs: number,
		periodMs = 0,
		onExpire?: () => void,
	): { status: NtdllStatusCode; previousState: boolean } {
		const obj = this.objectManager.getHandleObject<TimerObjectBody>(this.currentPid, timerHandle);
		if (!obj || obj.body?.kind !== 'timer') {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, previousState: false };
		}
		const t = obj.body;
		const previousState = t.signaled;
		if (t.timeoutHandle) {
			clearTimeout(t.timeoutHandle);
			t.timeoutHandle = null;
		}
		t.signaled = false;
		t.periodMs = Math.max(0, periodMs);

		const delayMs = dueTimeMs < 0 ? Math.abs(dueTimeMs) : Math.max(0, dueTimeMs);
		t.dueTimeMs = Date.now() + delayMs;

		if (delayMs === 0) {
			t.signaled = true;
			onExpire?.();
		} else {
			t.timeoutHandle = setTimeout(() => {
				t.signaled = true;
				t.timeoutHandle = null;
				onExpire?.();
			}, delayMs);
		}

		return { status: NtdllStatus.STATUS_SUCCESS, previousState };
	}

	NtCancelTimer(timerHandle: NtHandle): { status: NtdllStatusCode; currentState: boolean } {
		const obj = this.objectManager.getHandleObject<TimerObjectBody>(this.currentPid, timerHandle);
		if (!obj || obj.body?.kind !== 'timer') {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, currentState: false };
		}
		const t = obj.body;
		if (t.timeoutHandle) {
			clearTimeout(t.timeoutHandle);
			t.timeoutHandle = null;
		}
		t.dueTimeMs = null;
		return { status: NtdllStatus.STATUS_SUCCESS, currentState: t.signaled };
	}

	private isObjectSignaled(handle: NtHandle): { valid: boolean; signaled: boolean } {
		const obj = this.objectManager.getHandleObject<unknown>(this.currentPid, handle);
		if (!obj) return { valid: false, signaled: false };
		const body = obj.body as
			| EventObjectBody
			| MutantObjectBody
			| SemaphoreObjectBody
			| TimerObjectBody
			| ProcessObjectBody
			| ThreadObjectBody
			| undefined;
		if (!body) return { valid: true, signaled: true };

		switch (body.kind) {
			case 'event':
				return { valid: true, signaled: body.signaled };
			case 'mutant':
				return {
					valid: true,
					signaled: body.ownerTid === null || body.ownerTid === this.currentTid,
				};
			case 'semaphore':
				return { valid: true, signaled: body.count > 0 };
			case 'timer':
				if (!body.signaled && body.dueTimeMs !== null && Date.now() >= body.dueTimeMs) {
					body.signaled = true;
				}
				return { valid: true, signaled: body.signaled };
			case 'process': {
				const proc = this.processes.get(body.pid);
				return { valid: true, signaled: proc?.terminated ?? true };
			}
			case 'thread': {
				const th = this.threads.get(body.tid);
				return { valid: true, signaled: th?.terminated ?? true };
			}
			default:
				return { valid: true, signaled: true };
		}
	}

	private satisfyWaitObject(handle: NtHandle): void {
		const obj = this.objectManager.getHandleObject<unknown>(this.currentPid, handle);
		if (!obj) return;
		const body = obj.body as
			| EventObjectBody
			| MutantObjectBody
			| SemaphoreObjectBody
			| TimerObjectBody
			| undefined;
		if (!body) return;

		if (body.kind === 'event' && body.eventType === EventType.SynchronizationEvent) {
			body.signaled = false;
		} else if (body.kind === 'mutant') {
			body.ownerTid = this.currentTid;
			body.holdCount += 1;
		} else if (body.kind === 'semaphore') {
			if (body.count > 0) body.count -= 1;
		} else if (body.kind === 'timer' && body.timerType === TimerType.SynchronizationTimer) {
			body.signaled = false;
		}
	}

	async NtWaitForSingleObject(
		handle: NtHandle,
		_alertable = false,
		timeoutMs?: number,
	): Promise<NtdllStatusCode> {
		const first = this.isObjectSignaled(handle);
		if (!first.valid) return NtdllStatus.STATUS_INVALID_HANDLE;
		if (first.signaled) {
			this.satisfyWaitObject(handle);
			return NtdllStatus.STATUS_WAIT_0;
		}
		if (timeoutMs === 0) {
			return NtdllStatus.STATUS_TIMEOUT;
		}

		const deadline = timeoutMs !== undefined ? Date.now() + Math.max(0, timeoutMs) : Date.now() + 50;
		while (Date.now() < deadline) {
			await new Promise((r) => setTimeout(r, 2));
			const check = this.isObjectSignaled(handle);
			if (!check.valid) return NtdllStatus.STATUS_INVALID_HANDLE;
			if (check.signaled) {
				this.satisfyWaitObject(handle);
				return NtdllStatus.STATUS_WAIT_0;
			}
		}
		return NtdllStatus.STATUS_TIMEOUT;
	}

	async NtWaitForMultipleObjects(
		handles: NtHandle[],
		waitType: WaitTypeCode = WaitType.WaitAny,
		_alertable = false,
		timeoutMs?: number,
	): Promise<NtdllStatusCode> {
		if (handles.length === 0) {
			return NtdllStatus.STATUS_INVALID_PARAMETER;
		}

		const trySatisfy = (): NtdllStatusCode | null => {
			if (waitType === WaitType.WaitAny) {
				for (let i = 0; i < handles.length; i++) {
					const check = this.isObjectSignaled(handles[i]);
					if (!check.valid) return NtdllStatus.STATUS_INVALID_HANDLE;
					if (check.signaled) {
						this.satisfyWaitObject(handles[i]);
						return (NtdllStatus.STATUS_WAIT_0 + i) as NtdllStatusCode;
					}
				}
				return null;
			}

			for (const h of handles) {
				const check = this.isObjectSignaled(h);
				if (!check.valid) return NtdllStatus.STATUS_INVALID_HANDLE;
				if (!check.signaled) return null;
			}
			for (const h of handles) {
				this.satisfyWaitObject(h);
			}
			return NtdllStatus.STATUS_WAIT_0;
		};

		const immediate = trySatisfy();
		if (immediate !== null) return immediate;
		if (timeoutMs === 0) return NtdllStatus.STATUS_TIMEOUT;

		const deadline = timeoutMs !== undefined ? Date.now() + Math.max(0, timeoutMs) : Date.now() + 50;
		while (Date.now() < deadline) {
			await new Promise((r) => setTimeout(r, 2));
			const res = trySatisfy();
			if (res !== null) return res;
		}
		return NtdllStatus.STATUS_TIMEOUT;
	}

	async NtSignalAndWaitForSingleObject(
		signalHandle: NtHandle,
		waitHandle: NtHandle,
		alertable = false,
		timeoutMs?: number,
	): Promise<NtdllStatusCode> {
		const obj = this.objectManager.getHandleObject<unknown>(this.currentPid, signalHandle);
		if (!obj) return NtdllStatus.STATUS_INVALID_HANDLE;
		const body = obj.body as EventObjectBody | MutantObjectBody | SemaphoreObjectBody | undefined;
		if (!body) return NtdllStatus.STATUS_OBJECT_TYPE_MISMATCH;

		if (body.kind === 'event') {
			this.NtSetEvent(signalHandle);
		} else if (body.kind === 'mutant') {
			const rel = this.NtReleaseMutant(signalHandle);
			if (rel.status !== NtdllStatus.STATUS_SUCCESS) return rel.status;
		} else if (body.kind === 'semaphore') {
			const rel = this.NtReleaseSemaphore(signalHandle, 1);
			if (rel.status !== NtdllStatus.STATUS_SUCCESS) return rel.status;
		} else {
			return NtdllStatus.STATUS_OBJECT_TYPE_MISMATCH;
		}

		return this.NtWaitForSingleObject(waitHandle, alertable, timeoutMs);
	}

	async NtDelayExecution(_alertable = false, delayMs = 0): Promise<NtdllStatusCode> {
		const ms = delayMs < 0 ? Math.abs(delayMs) : delayMs;
		if (ms > 0) {
			await new Promise((r) => setTimeout(r, Math.min(ms, 5000)));
		}
		return NtdllStatus.STATUS_SUCCESS;
	}

	NtYieldExecution(): NtdllStatusCode {
		return NtdllStatus.STATUS_SUCCESS;
	}

	NtQueryObject(
		handle: NtHandle,
		infoClass: ObjectInformationClassCode = ObjectInformationClass.ObjectBasicInformation,
	): { status: NtdllStatusCode; info?: Record<string, unknown> } {
		const query = this.objectManager.queryObject(this.currentPid, handle);
		const rawObj = this.objectManager.getHandleObject<unknown>(this.currentPid, handle);
		if (!query || !rawObj) {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE };
		}
		const customTypeName = (rawObj.body as { ntTypeName?: string } | undefined)?.ntTypeName;

		switch (infoClass) {
			case ObjectInformationClass.ObjectBasicInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						attributes: query.attributes,
						grantedAccess: query.accessMask,
						handleCount: query.handleCount,
						pointerCount: query.pointerCount,
						nameInfoSize: query.fullPath ? query.fullPath.length * 2 : 0,
						typeNameSize: (customTypeName ?? query.type).length * 2,
					},
				};
			case ObjectInformationClass.ObjectNameInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { name: query.fullPath ?? '' },
				};
			case ObjectInformationClass.ObjectTypeInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						typeName: customTypeName ?? query.type,
						totalNumberOfHandles: query.handleCount,
					},
				};
			default:
				return { status: NtdllStatus.STATUS_INVALID_INFO_CLASS };
		}
	}

	NtDuplicateObject(
		sourceProcessHandle: NtHandle,
		sourceHandle: NtHandle,
		targetProcessHandle: NtHandle,
		desiredAccess = 0,
		handleAttributes = 0,
		options = DuplicateHandleOptions.DUPLICATE_SAME_ACCESS,
	): { status: NtdllStatusCode; targetHandle: NtHandle } {
		const srcProc = this.resolveProcessFromHandle(sourceProcessHandle);
		const dstProc = this.resolveProcessFromHandle(targetProcessHandle);
		if (!srcProc || !dstProc) {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, targetHandle: INVALID_HANDLE_VALUE };
		}
		const res = this.objectManager.duplicateHandle(srcProc.pid, sourceHandle, dstProc.pid, {
			desiredAccess,
			inherit: (handleAttributes & NtObjectAttributes.OBJ_INHERIT) !== 0,
			flags: options,
		});
		return { status: res.status, targetHandle: res.handle };
	}

	NtOpenDirectoryObject(
		desiredAccess: number,
		objectAttributes: NtObjectAttributesInput | string,
	): { status: NtdllStatusCode; directoryHandle: NtHandle } {
		const ntPath = this.resolveObjectPath(objectAttributes);
		if (!ntPath) {
			return { status: NtdllStatus.STATUS_OBJECT_NAME_INVALID, directoryHandle: INVALID_HANDLE_VALUE };
		}
		const opened = this.objectManager.openObject(ntPath, {
			expectedType: 'Directory',
			pid: this.currentPid,
			accessMask: desiredAccess,
		});
		return { status: opened.status, directoryHandle: opened.handle };
	}

	NtQueryDirectoryObject(
		directoryHandle: NtHandle,
		options?: { returnSingleEntry?: boolean; restartScan?: boolean; context?: number },
	): {
		status: NtdllStatusCode;
		entries: NtObjectDirectoryEntry[];
		context: number;
	} {
		const all = this.objectManager.listDirectory({ pid: this.currentPid, handle: directoryHandle });
		if (!all) {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, entries: [], context: 0 };
		}
		const start = options?.restartScan ? 0 : (options?.context ?? 0);
		if (start >= all.length) {
			return { status: NtdllStatus.STATUS_NO_MORE_ENTRIES, entries: [], context: start };
		}
		const entries = options?.returnSingleEntry ? [all[start]] : all.slice(start);
		return {
			status: NtdllStatus.STATUS_SUCCESS,
			entries,
			context: start + entries.length,
		};
	}

	NtOpenSymbolicLinkObject(
		desiredAccess: number,
		objectAttributes: NtObjectAttributesInput | string,
	): { status: NtdllStatusCode; linkHandle: NtHandle } {
		const ntPath = this.resolveObjectPath(objectAttributes);
		if (!ntPath) {
			return { status: NtdllStatus.STATUS_OBJECT_NAME_INVALID, linkHandle: INVALID_HANDLE_VALUE };
		}
		const opened = this.objectManager.openObject<NtSymbolicLinkBody>(ntPath, {
			expectedType: 'SymbolicLink',
			pid: this.currentPid,
			accessMask: desiredAccess,
			followFinalSymlink: false,
		});
		return { status: opened.status, linkHandle: opened.handle };
	}

	NtQuerySymbolicLinkObject(
		linkHandle: NtHandle,
	): { status: NtdllStatusCode; linkTarget: string } {
		const obj = this.objectManager.getHandleObject<NtSymbolicLinkBody>(
			this.currentPid,
			linkHandle,
			'SymbolicLink',
		);
		if (!obj) {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, linkTarget: '' };
		}
		return { status: NtdllStatus.STATUS_SUCCESS, linkTarget: obj.body.target };
	}

	// =========================================================================
	// 5. Process, Thread, Token, I/O Completion, Time, ALPC & CSR
	// =========================================================================

	NtQuerySystemInformation(
		infoClass: SystemInformationClassCode,
	): { status: NtdllStatusCode; info?: Record<string, unknown> } {
		const now = Date.now();
		const profile = WINDOWS_VERSION_PROFILES[this.registry.getWindowsVersionKey()];

		switch (infoClass) {
			case SystemInformationClass.SystemBasicInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						timerResolution: 156250,
						pageSize: PAGE_SIZE,
						numberOfPhysicalPages: 1_048_576,
						lowestPhysicalPageNumber: 1,
						highestPhysicalPageNumber: 1_048_576,
						allocationGranularity: ALLOCATION_GRANULARITY,
						minimumUserModeAddress: 0x00010000,
						maximumUserModeAddress: 0x7ffeffff,
						numberOfProcessors: 4,
					},
				};
			case SystemInformationClass.SystemProcessorInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						processorArchitecture: 9, // PROCESSOR_ARCHITECTURE_AMD64
						processorLevel: 6,
						processorRevision: 0x3a09,
						maximumProcessors: 4,
						processorFeatureBits: 0x00000001,
					},
				};
			case SystemInformationClass.SystemPerformanceInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						idleProcessTime: BigInt(Math.max(0, now - this.bootTimeMs)) * 10000n,
						availablePages: 786_432,
						committedPages: 262_144,
						commitLimit: 2_097_152,
						systemCalls: 1024,
					},
				};
			case SystemInformationClass.SystemTimeOfDayInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						bootTime: unixMsToFileTime(this.bootTimeMs),
						currentTime: unixMsToFileTime(now),
						timeZoneBias: 0n,
						timeZoneId: 0,
					},
				};
			case SystemInformationClass.SystemProcessInformation: {
				const processes = [...this.processes.values()].map((p) => ({
					uniqueProcessId: p.pid,
					inheritedFromUniqueProcessId: p.parentPid,
					imageName: p.imageName,
					sessionId: p.sessionId,
					numberOfThreads: p.threads.size,
					basePriority: p.basePriority,
					terminated: p.terminated,
				}));
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { processes, osBuild: profile.buildNumber },
				};
			}
			case SystemInformationClass.SystemModuleInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						numberOfModules: this.modules.length,
						modules: this.modules.map((m) => ({ ...m })),
					},
				};
			case SystemInformationClass.SystemHandleInformation: {
				const handles: Array<{
					uniqueProcessId: number;
					handleValue: NtHandle;
					objectType: string;
					grantedAccess: number;
				}> = [];
				for (const pid of this.processes.keys()) {
					for (const entry of this.objectManager.listProcessHandles(pid)) {
						handles.push({
							uniqueProcessId: pid,
							handleValue: entry.handle,
							objectType: entry.object.type,
							grantedAccess: entry.accessMask,
						});
					}
				}
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { numberOfHandles: handles.length, handles },
				};
			}
			default:
				return { status: NtdllStatus.STATUS_INVALID_INFO_CLASS };
		}
	}

	NtQueryInformationProcess(
		processHandle: NtHandle,
		infoClass: ProcessInformationClassCode,
	): { status: NtdllStatusCode; info?: Record<string, unknown> } {
		const proc = this.resolveProcessFromHandle(processHandle);
		if (!proc) return { status: NtdllStatus.STATUS_INVALID_HANDLE };

		switch (infoClass) {
			case ProcessInformationClass.ProcessBasicInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						exitStatus: proc.exitStatus,
						pebBaseAddress: proc.pebAddress,
						affinityMask: 0x0f,
						basePriority: proc.basePriority,
						uniqueProcessId: proc.pid,
						inheritedFromUniqueProcessId: proc.parentPid,
					},
				};
			case ProcessInformationClass.ProcessDebugPort:
				return { status: NtdllStatus.STATUS_SUCCESS, info: { debugPort: 0 } };
			case ProcessInformationClass.ProcessSessionInformation:
				return { status: NtdllStatus.STATUS_SUCCESS, info: { sessionId: proc.sessionId } };
			case ProcessInformationClass.ProcessWow64Information:
				return { status: NtdllStatus.STATUS_SUCCESS, info: { wow64Peb: 0 } };
			case ProcessInformationClass.ProcessImageFileName:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { imageFileName: `\\Device\\HarddiskVolume1\\Windows\\System32\\${proc.imageName}` },
				};
			case ProcessInformationClass.ProcessBreakOnTermination:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { breakOnTermination: proc.breakOnTermination ? 1 : 0 },
				};
			case ProcessInformationClass.ProcessDefaultHardErrorMode:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { hardErrorMode: proc.hardErrorMode },
				};
			default:
				return { status: NtdllStatus.STATUS_INVALID_INFO_CLASS };
		}
	}

	NtSetInformationProcess(
		processHandle: NtHandle,
		infoClass: ProcessInformationClassCode,
		info: Record<string, unknown>,
	): NtdllStatusCode {
		const proc = this.resolveProcessFromHandle(processHandle);
		if (!proc) return NtdllStatus.STATUS_INVALID_HANDLE;

		switch (infoClass) {
			case ProcessInformationClass.ProcessBasePriority:
				proc.basePriority = Number(info.basePriority ?? proc.basePriority);
				return NtdllStatus.STATUS_SUCCESS;
			case ProcessInformationClass.ProcessPriorityClass:
				proc.priorityClass = Number(info.priorityClass ?? proc.priorityClass);
				return NtdllStatus.STATUS_SUCCESS;
			case ProcessInformationClass.ProcessDefaultHardErrorMode:
				proc.hardErrorMode = Number(info.hardErrorMode ?? proc.hardErrorMode);
				return NtdllStatus.STATUS_SUCCESS;
			case ProcessInformationClass.ProcessBreakOnTermination:
				proc.breakOnTermination = Boolean(info.breakOnTermination);
				return NtdllStatus.STATUS_SUCCESS;
			default:
				return NtdllStatus.STATUS_INVALID_INFO_CLASS;
		}
	}

	NtQueryInformationThread(
		threadHandle: NtHandle,
		infoClass: ThreadInformationClassCode,
	): { status: NtdllStatusCode; info?: Record<string, unknown> } {
		const th = this.resolveThreadFromHandle(threadHandle);
		if (!th) return { status: NtdllStatus.STATUS_INVALID_HANDLE };

		switch (infoClass) {
			case ThreadInformationClass.ThreadBasicInformation:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						exitStatus: th.exitStatus,
						tebBaseAddress: th.tebAddress,
						clientId: { uniqueProcess: th.pid, uniqueThread: th.tid },
						affinityMask: 0x0f,
						priority: th.priority,
						basePriority: th.priority,
					},
				};
			case ThreadInformationClass.ThreadTimes:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: {
						creationTime: unixMsToFileTime(th.createdAt),
						exitTime: th.terminated ? unixMsToFileTime(Date.now()) : 0n,
						kernelTime: 0n,
						userTime: 0n,
					},
				};
			case ThreadInformationClass.ThreadQuerySetWin32StartAddress:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { startAddress: th.startAddress },
				};
			case ThreadInformationClass.ThreadIsIoPending:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { isIoPending: false },
				};
			case ThreadInformationClass.ThreadHideFromDebugger:
				return {
					status: NtdllStatus.STATUS_SUCCESS,
					info: { hideFromDebugger: th.hideFromDebugger },
				};
			default:
				return { status: NtdllStatus.STATUS_INVALID_INFO_CLASS };
		}
	}

	NtSetInformationThread(
		threadHandle: NtHandle,
		infoClass: ThreadInformationClassCode,
		info: Record<string, unknown>,
	): NtdllStatusCode {
		const th = this.resolveThreadFromHandle(threadHandle);
		if (!th) return NtdllStatus.STATUS_INVALID_HANDLE;

		switch (infoClass) {
			case ThreadInformationClass.ThreadPriority:
				th.priority = Number(info.priority ?? th.priority);
				return NtdllStatus.STATUS_SUCCESS;
			case ThreadInformationClass.ThreadIdealProcessor:
				th.idealProcessor = Number(info.idealProcessor ?? th.idealProcessor);
				return NtdllStatus.STATUS_SUCCESS;
			case ThreadInformationClass.ThreadHideFromDebugger:
				th.hideFromDebugger = true;
				return NtdllStatus.STATUS_SUCCESS;
			case ThreadInformationClass.ThreadImpersonationToken: {
				const tokenHandle = info.tokenHandle as NtHandle | null | undefined;
				if (tokenHandle === null || tokenHandle === 0) {
					th.impersonationTokenHandle = null;
					return NtdllStatus.STATUS_SUCCESS;
				}
				const tokenObj = this.objectManager.getHandleObject<TokenObjectBody>(
					this.currentPid,
					tokenHandle!,
					'Token',
				);
				if (!tokenObj || tokenObj.body?.kind !== 'token') {
					return NtdllStatus.STATUS_INVALID_HANDLE;
				}
				th.impersonationTokenHandle = tokenObj.body.lsaTokenHandle;
				return NtdllStatus.STATUS_SUCCESS;
			}
			default:
				return NtdllStatus.STATUS_INVALID_INFO_CLASS;
		}
	}

	NtOpenProcess(
		desiredAccess: number,
		clientId: { uniqueProcess: number; uniqueThread?: number },
	): { status: NtdllStatusCode; processHandle: NtHandle } {
		const proc = this.processes.get(clientId.uniqueProcess);
		if (!proc) {
			return { status: NtdllStatus.STATUS_INVALID_CID, processHandle: INVALID_HANDLE_VALUE };
		}
		const created = this.objectManager.createObject<ProcessObjectBody>({
			type: 'Process',
			body: { kind: 'process', pid: proc.pid },
			pid: this.currentPid,
			accessMask: desiredAccess,
		});
		return { status: created.status, processHandle: created.handle };
	}

	NtTerminateProcess(
		processHandle: NtHandle = CURRENT_PROCESS_HANDLE,
		exitStatus: NtdllStatusCode = NtdllStatus.STATUS_SUCCESS,
	): NtdllStatusCode {
		const proc = this.resolveProcessFromHandle(processHandle);
		if (!proc) return NtdllStatus.STATUS_INVALID_HANDLE;
		proc.terminated = true;
		proc.exitStatus = exitStatus;
		for (const tid of proc.threads) {
			const th = this.threads.get(tid);
			if (th) {
				th.terminated = true;
				th.exitStatus = exitStatus;
			}
		}
		if (this.csrss.getProcess(proc.pid)) {
			this.csrss.unregisterProcess(proc.pid);
		}
		return NtdllStatus.STATUS_SUCCESS;
	}

	NtCreateThreadEx(
		desiredAccess: number = NtAccessMask.GENERIC_ALL,
		processHandle: NtHandle = CURRENT_PROCESS_HANDLE,
		startRoutine = 0,
		argument = 0,
		createFlags = 0,
	): { status: NtdllStatusCode; threadHandle: NtHandle; tid: number } {
		const proc = this.resolveProcessFromHandle(processHandle);
		if (!proc) {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, threadHandle: INVALID_HANDLE_VALUE, tid: 0 };
		}
		if (proc.terminated) {
			return {
				status: NtdllStatus.STATUS_PROCESS_IS_TERMINATING,
				threadHandle: INVALID_HANDLE_VALUE,
				tid: 0,
			};
		}
		const tid = this.nextTid;
		this.nextTid += 4;
		const createSuspended = (createFlags & 0x00000001) !== 0;

		const th: NtThreadState = {
			tid,
			pid: proc.pid,
			startAddress: startRoutine,
			parameter: argument,
			priority: proc.basePriority,
			idealProcessor: 0,
			suspendCount: createSuspended ? 1 : 0,
			terminated: false,
			exitStatus: NtdllStatus.STATUS_PENDING,
			hideFromDebugger: false,
			impersonationTokenHandle: null,
			createdAt: Date.now(),
			tebAddress: 0x7ffde000 - tid * 4,
		};
		this.threads.set(tid, th);
		proc.threads.add(tid);

		const created = this.objectManager.createObject<ThreadObjectBody>({
			type: 'Thread',
			body: { kind: 'thread', pid: proc.pid, tid },
			pid: this.currentPid,
			accessMask: desiredAccess,
		});
		return { status: created.status, threadHandle: created.handle, tid };
	}

	NtSuspendThread(threadHandle: NtHandle): { status: NtdllStatusCode; previousSuspendCount: number } {
		const th = this.resolveThreadFromHandle(threadHandle);
		if (!th) return { status: NtdllStatus.STATUS_INVALID_HANDLE, previousSuspendCount: 0 };
		const prev = th.suspendCount;
		th.suspendCount += 1;
		return { status: NtdllStatus.STATUS_SUCCESS, previousSuspendCount: prev };
	}

	NtResumeThread(threadHandle: NtHandle): { status: NtdllStatusCode; previousSuspendCount: number } {
		const th = this.resolveThreadFromHandle(threadHandle);
		if (!th) return { status: NtdllStatus.STATUS_INVALID_HANDLE, previousSuspendCount: 0 };
		const prev = th.suspendCount;
		if (th.suspendCount > 0) th.suspendCount -= 1;
		return { status: NtdllStatus.STATUS_SUCCESS, previousSuspendCount: prev };
	}

	NtTerminateThread(
		threadHandle: NtHandle = CURRENT_THREAD_HANDLE,
		exitStatus: NtdllStatusCode = NtdllStatus.STATUS_SUCCESS,
	): NtdllStatusCode {
		const th = this.resolveThreadFromHandle(threadHandle);
		if (!th) return NtdllStatus.STATUS_INVALID_HANDLE;
		th.terminated = true;
		th.exitStatus = exitStatus;
		this.csrss.unregisterThread(th.pid, th.tid);
		return NtdllStatus.STATUS_SUCCESS;
	}

	NtOpenProcessToken(
		processHandle: NtHandle,
		desiredAccess: number = NtAccessMask.GENERIC_READ,
	): { status: NtdllStatusCode; tokenHandle: NtHandle } {
		const proc = this.resolveProcessFromHandle(processHandle);
		if (!proc) {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, tokenHandle: INVALID_HANDLE_VALUE };
		}
		if (!proc.tokenHandle || !this.lsass.getToken(proc.tokenHandle)) {
			return { status: NtdllStatus.STATUS_NO_TOKEN, tokenHandle: INVALID_HANDLE_VALUE };
		}
		const created = this.objectManager.createObject<TokenObjectBody>({
			type: 'Token',
			body: { kind: 'token', lsaTokenHandle: proc.tokenHandle },
			pid: this.currentPid,
			accessMask: desiredAccess,
		});
		return { status: created.status, tokenHandle: created.handle };
	}

	NtOpenThreadToken(
		threadHandle: NtHandle,
		desiredAccess: number = NtAccessMask.GENERIC_READ,
		openAsSelf = false,
	): { status: NtdllStatusCode; tokenHandle: NtHandle } {
		const th = this.resolveThreadFromHandle(threadHandle);
		if (!th) {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, tokenHandle: INVALID_HANDLE_VALUE };
		}
		let lsaHandle = th.impersonationTokenHandle;
		if (!lsaHandle && openAsSelf) {
			lsaHandle = this.processes.get(th.pid)?.tokenHandle ?? null;
		}
		if (!lsaHandle || !this.lsass.getToken(lsaHandle)) {
			return { status: NtdllStatus.STATUS_NO_TOKEN, tokenHandle: INVALID_HANDLE_VALUE };
		}
		const created = this.objectManager.createObject<TokenObjectBody>({
			type: 'Token',
			body: { kind: 'token', lsaTokenHandle: lsaHandle },
			pid: this.currentPid,
			accessMask: desiredAccess,
		});
		return { status: created.status, tokenHandle: created.handle };
	}

	NtQueryInformationToken(
		tokenHandle: NtHandle,
		infoClass: TokenInformationClassCode = TokenInformationClass.TokenUser,
	): { status: NtdllStatusCode; info?: TokenInfoValue; token?: AccessToken } {
		const obj = this.objectManager.getHandleObject<TokenObjectBody>(
			this.currentPid,
			tokenHandle,
			'Token',
		);
		if (!obj || obj.body?.kind !== 'token') {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE };
		}
		const res = this.lsass.getTokenInformation(obj.body.lsaTokenHandle, infoClass);
		return {
			status: res.status,
			info: res.value,
			token: this.lsass.getToken(obj.body.lsaTokenHandle) ?? undefined,
		};
	}

	NtAdjustPrivilegesToken(
		tokenHandle: NtHandle,
		disableAllPrivileges: boolean,
		privileges: Array<{ name: PrivilegeName; enable: boolean }> = [],
	): { status: NtdllStatusCode; adjusted: Array<{ name: PrivilegeName; enabled: boolean }> } {
		const obj = this.objectManager.getHandleObject<TokenObjectBody>(
			this.currentPid,
			tokenHandle,
			'Token',
		);
		if (!obj || obj.body?.kind !== 'token') {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, adjusted: [] };
		}
		const token = this.lsass.getToken(obj.body.lsaTokenHandle);
		if (!token) {
			return { status: NtdllStatus.STATUS_INVALID_HANDLE, adjusted: [] };
		}

		const adjusted: Array<{ name: PrivilegeName; enabled: boolean }> = [];
		if (disableAllPrivileges) {
			for (const p of token.privileges.privileges) {
				this.lsass.adjustTokenPrivilege(obj.body.lsaTokenHandle, p.name, false);
				adjusted.push({ name: p.name, enabled: false });
			}
			return { status: NtdllStatus.STATUS_SUCCESS, adjusted };
		}

		let allFound = true;
		for (const req of privileges) {
			const res = this.lsass.adjustTokenPrivilege(obj.body.lsaTokenHandle, req.name, req.enable);
			if (res.ok) {
				adjusted.push({ name: req.name, enabled: req.enable });
			} else {
				allFound = false;
			}
		}
		return {
			status: allFound ? NtdllStatus.STATUS_SUCCESS : NtdllStatus.STATUS_NOT_FOUND,
			adjusted,
		};
	}

	NtQuerySystemTime(): { status: NtdllStatusCode; systemTime: bigint } {
		return {
			status: NtdllStatus.STATUS_SUCCESS,
			systemTime: unixMsToFileTime(Date.now()),
		};
	}

	NtQueryPerformanceCounter(): {
		status: NtdllStatusCode;
		performanceCounter: bigint;
		performanceFrequency: bigint;
	} {
		const elapsedMs = Math.max(0, Date.now() - this.bootTimeMs);
		const counter = BigInt(elapsedMs) * 10_000n + (BigInt(Date.now()) * 1_000_000n - this.perfStartNs) / 100n;
		return {
			status: NtdllStatus.STATUS_SUCCESS,
			performanceCounter: counter >= 0n ? counter : 0n,
			performanceFrequency: PERF_COUNTER_FREQUENCY,
		};
	}

	NtCreateIoCompletion(
		desiredAccess: number = NtAccessMask.GENERIC_ALL,
		objectAttributes?: NtObjectAttributesInput | string,
		numberOfConcurrentThreads = 0,
	): { status: NtdllStatusCode; ioCompletionHandle: NtHandle } {
		const ntPath = this.resolveObjectPath(objectAttributes);
		const created = this.objectManager.createObject<IoCompletionObjectBody>({
			type: 'Event',
			path: ntPath,
			body: {
				kind: 'ioCompletion',
				ntTypeName: 'IoCompletion',
				maxConcurrentThreads: numberOfConcurrentThreads,
				queue: [],
			},
			pid: this.currentPid,
			accessMask: desiredAccess,
			openIfExists: true,
		});
		if (created.status !== NtStatus.STATUS_SUCCESS) {
			return { status: created.status, ioCompletionHandle: INVALID_HANDLE_VALUE };
		}
		return { status: NtdllStatus.STATUS_SUCCESS, ioCompletionHandle: created.handle };
	}

	NtSetIoCompletion(
		ioCompletionHandle: NtHandle,
		keyContext: number,
		apcContext: number,
		ioStatus: NtdllStatusCode = NtdllStatus.STATUS_SUCCESS,
		ioStatusInformation = 0,
	): NtdllStatusCode {
		const obj = this.objectManager.getHandleObject<IoCompletionObjectBody>(
			this.currentPid,
			ioCompletionHandle,
		);
		if (!obj || obj.body?.kind !== 'ioCompletion') {
			return NtdllStatus.STATUS_INVALID_HANDLE;
		}
		obj.body.queue.push({ keyContext, apcContext, ioStatus, ioStatusInformation });
		return NtdllStatus.STATUS_SUCCESS;
	}

	async NtRemoveIoCompletion(
		ioCompletionHandle: NtHandle,
		timeoutMs = 0,
	): Promise<{
		status: NtdllStatusCode;
		keyContext: number;
		apcContext: number;
		ioStatusBlock: NtIoStatusBlock;
	}> {
		const obj = this.objectManager.getHandleObject<IoCompletionObjectBody>(
			this.currentPid,
			ioCompletionHandle,
		);
		if (!obj || obj.body?.kind !== 'ioCompletion') {
			return {
				status: NtdllStatus.STATUS_INVALID_HANDLE,
				keyContext: 0,
				apcContext: 0,
				ioStatusBlock: { status: NtdllStatus.STATUS_INVALID_HANDLE, information: 0 },
			};
		}

		const tryPop = (): IoCompletionPacket | undefined => obj.body.queue.shift();
		let pkt = tryPop();
		if (!pkt && timeoutMs > 0) {
			const deadline = Date.now() + timeoutMs;
			while (!pkt && Date.now() < deadline) {
				await new Promise((r) => setTimeout(r, 2));
				pkt = tryPop();
			}
		}

		if (!pkt) {
			return {
				status: NtdllStatus.STATUS_TIMEOUT,
				keyContext: 0,
				apcContext: 0,
				ioStatusBlock: { status: NtdllStatus.STATUS_TIMEOUT, information: 0 },
			};
		}

		return {
			status: NtdllStatus.STATUS_SUCCESS,
			keyContext: pkt.keyContext,
			apcContext: pkt.apcContext,
			ioStatusBlock: { status: pkt.ioStatus, information: pkt.ioStatusInformation },
		};
	}

	NtRaiseHardError(
		errorStatus: number,
		parameters: Array<string | number> = [],
		validResponseOptions: HardErrorResponseOptionCode = HardErrorResponseOption.OptionOk,
	): { status: NtdllStatusCode; response: HardErrorResponseCode; id: number; message: string } {
		const res = this.csrss.NtRaiseHardError(
			errorStatus,
			parameters,
			validResponseOptions,
			this.currentPid,
		);
		return {
			status: res.status as NtdllStatusCode,
			response: res.response,
			id: res.entry.id,
			message: res.entry.message,
		};
	}

	// =========================================================================
	// ALPC (backed by AlpcBus)
	// =========================================================================

	NtCreatePort<TReq = unknown, TReply = unknown>(
		portName: string,
		handler: AlpcPortHandler<TReq, TReply>,
		options: AlpcCreatePortOptions = {},
	) {
		return this.alpc.createPort(portName, handler, {
			serverPid: this.currentPid,
			...options,
		});
	}

	NtConnectPort(portName: string, options: AlpcConnectPortOptions = {}) {
		return this.alpc.connectPort(portName, this.currentPid, {
			clientTid: this.currentTid,
			...options,
		});
	}

	async NtRequestWaitReplyPort<TReq = unknown, TReply = unknown>(
		portHandle: NtHandle,
		message: AlpcMessageInput<TReq>,
	) {
		return this.alpc.requestWaitReply<TReq, TReply>(portHandle, message, this.currentPid);
	}

	NtAlpcCreatePort<TReq = unknown, TReply = unknown>(
		portName: string,
		handler: AlpcPortHandler<TReq, TReply>,
		options: AlpcCreatePortOptions = {},
	) {
		return this.alpc.createPort(portName, handler, {
			serverPid: this.currentPid,
			...options,
		});
	}

	NtAlpcConnectPort(portName: string, options: AlpcConnectPortOptions = {}) {
		return this.alpc.connectPort(portName, this.currentPid, {
			clientTid: this.currentTid,
			...options,
		});
	}

	async NtAlpcSendWaitReceivePort<TReq = unknown, TReply = unknown>(
		portHandle: NtHandle,
		sendMessage?: AlpcMessageInput<TReq>,
		flags = 0,
	) {
		if (!sendMessage) {
			return {
				messageId: 0,
				status: NtdllStatus.STATUS_SUCCESS as NtdllStatusCode,
				opcode: 0,
				payload: undefined as unknown as TReply,
				serverPid: -1,
				timestamp: Date.now(),
			};
		}
		// Bit 0x10000 (ALPC_MSGFLG_SYNC_REQUEST) or default sends request/reply; 0x20000 is datagram.
		if ((flags & 0x20000) !== 0) {
			const sent = this.alpc.sendMessage(portHandle, sendMessage, this.currentPid);
			return {
				messageId: sent.messageId,
				status: sent.status,
				opcode: sendMessage.opcode,
				payload: undefined as unknown as TReply,
				serverPid: -1,
				timestamp: Date.now(),
			};
		}
		return this.alpc.requestWaitReply<TReq, TReply>(portHandle, sendMessage, this.currentPid);
	}

	NtAlpcDisconnectPort(portHandle: NtHandle, _flags = 0): NtdllStatusCode {
		return this.alpc.disconnectPort(portHandle, this.currentPid);
	}

	// =========================================================================
	// CSR (backed by CsrssServer)
	// =========================================================================

	CsrClientCallServer(request: Omit<CsrClientRequest, 'clientPid'> & { clientPid?: number }): CsrClientReply {
		return this.csrss.CsrClientCallServer({
			...request,
			clientPid: request.clientPid ?? this.currentPid,
			clientTid: request.clientTid ?? this.currentTid,
		});
	}

	CsrGetProcessId(): number {
		return this.csrss.pid;
	}

	CsrNewThread(tid?: number): { status: NtdllStatusCode; tid: number } {
		const targetTid = tid ?? this.nextTid;
		if (tid === undefined) {
			this.nextTid += 4;
		}
		const res = this.csrss.registerThread(this.currentPid, targetTid);
		return { status: res.status as NtdllStatusCode, tid: targetTid };
	}
}
