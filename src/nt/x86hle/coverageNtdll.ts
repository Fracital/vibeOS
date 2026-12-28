// ntdll.dll exports without another handler in the Win32 HLE: process and
// thread queries beyond what the ported syscall bridge answers, volume, file
// and directory information over the NtKernel file handles, object and key
// queries, SIDs, ACLs and security descriptors over their documented layouts,
// environment blocks, string and large integer helpers, generic tables that
// call the guest compare and allocate routines, PE header lookups, path
// conversions, sections, and the ETW and SQM calls a process makes when no
// trace session or telemetry consent exists.
//
// Where ntdll/hleBridge.ts already marshals a call for the current process or
// thread, the handler here hands it that call first so its state (priority,
// hard error mode, impersonation) stays the one source of truth.

import { CoverageCall, def, defBoth, defCdecl, defForward, msToFileTime, readGuid, writeGuid } from './apiCoverageCore';
import { MEM_COMMIT, MEM_RELEASE, MEM_RESERVE, PEB_ADDR, TEB_ADDR } from './memory';
import { sidBytes } from './coverageAdvapi32';
import { shortNameOf } from './coverageKernel32';
import { fromBridgeHandle } from '../ntdll/hleBridge';
import { RegValueType, type RegValue } from '../types';

const NT = 'ntdll.dll';
const both = (stem: string): string[] => [`Nt${stem}`, `Zw${stem}`];

const STATUS_SUCCESS = 0;
const STATUS_TIMEOUT = 0x102;
const STATUS_MORE_ENTRIES = 0x105;
const STATUS_NOT_ALL_ASSIGNED = 0x106;
const STATUS_OBJECT_NAME_EXISTS = 0x4000_0000;
const STATUS_IMAGE_NOT_AT_BASE = 0x4000_0003;
const STATUS_BUFFER_OVERFLOW = 0x8000_0005;
const STATUS_NO_MORE_FILES = 0x8000_0006;
const STATUS_NO_MORE_ENTRIES = 0x8000_001a;
const STATUS_UNSUCCESSFUL = 0xc000_0001;
const STATUS_INVALID_INFO_CLASS = 0xc000_0003;
const STATUS_INFO_LENGTH_MISMATCH = 0xc000_0004;
const STATUS_ACCESS_VIOLATION = 0xc000_0005;
const STATUS_INVALID_HANDLE = 0xc000_0008;
const STATUS_INVALID_CID = 0xc000_000b;
const STATUS_INVALID_PARAMETER = 0xc000_000d;
const STATUS_NO_SUCH_FILE = 0xc000_000f;
const STATUS_INVALID_DEVICE_REQUEST = 0xc000_0010;
const STATUS_NOT_MAPPED_VIEW = 0xc000_0019;
const STATUS_ACCESS_DENIED = 0xc000_0022;
const STATUS_BUFFER_TOO_SMALL = 0xc000_0023;
const STATUS_OBJECT_TYPE_MISMATCH = 0xc000_0024;
const STATUS_OBJECT_NAME_INVALID = 0xc000_0033;
const STATUS_OBJECT_NAME_NOT_FOUND = 0xc000_0034;
const STATUS_OBJECT_NAME_COLLISION = 0xc000_0035;
const STATUS_EAS_NOT_SUPPORTED = 0xc000_004f;
const STATUS_NO_EAS_ON_FILE = 0xc000_0052;
const STATUS_UNKNOWN_REVISION = 0xc000_0058;
const STATUS_NO_SUCH_PRIVILEGE = 0xc000_0060;
const STATUS_PRIVILEGE_NOT_HELD = 0xc000_0061;
const STATUS_INVALID_SID = 0xc000_0078;
const STATUS_INVALID_SECURITY_DESCR = 0xc000_0079;
const STATUS_NO_TOKEN = 0xc000_007c;
const STATUS_ALLOTTED_SPACE_EXCEEDED = 0xc000_0099;
const STATUS_NOT_SUPPORTED = 0xc000_00bb;
const STATUS_VARIABLE_NOT_FOUND = 0xc000_0100;
const STATUS_DIRECTORY_NOT_EMPTY = 0xc000_0101;
const STATUS_CANNOT_DELETE = 0xc000_0121;
const STATUS_INVALID_ADDRESS = 0xc000_0141;
const STATUS_NOT_FOUND = 0xc000_0225;
const STATUS_DRIVER_UNABLE_TO_LOAD = 0xc000_026c;
const STATUS_PORT_NOT_SET = 0xc000_0353;

const ERROR_SUCCESS = 0;
const ERROR_INVALID_HANDLE = 6;

const CURRENT_PROCESS = 0xffff_ffff;
const CURRENT_THREAD = 0xffff_fffe;
const USER_SID = 'S-1-5-21-3623811015-3361044348-30300820-1001';
const START_MS = Date.now();

// ---------------------------------------------------------------------------
// per-subsystem state: tests and secondary hosts each get their own

interface SectionObject {
	size: number;
	posixPath: string | null;
	image: boolean;
	protect: number;
	name: string | null;
}

interface NtdllState {
	enabledPrivileges: Set<number>;
	priorityClass: number;
	priorityBoostDisabled: number;
	ioPriority: number;
	executeFlags: number;
	quota: { min: number; max: number };
	cookie: number;
	handleFlags: Map<number, number>;
	activityIds: Map<number, Uint8Array>;
	nextRegHandle: bigint;
	defaultLocale: { user: number; system: number };
	uiLanguage: number;
	timerResolution: number;
	genericTables: Map<number, number[]>;
	dirCursors: Map<number, { names: string[] | null; index: number; mask: string }>;
	sections: Map<string, SectionObject>;
	views: Map<number, { section: SectionObject; offset: number; size: number; refs: number }>;
	bootStatus: Map<number, Uint8Array>;
	wnf: Map<string, Uint8Array>;
	systemRoot: number;
}

const STATES = new WeakMap<object, NtdllState>();
const stateOf = (c: CoverageCall): NtdllState => {
	let s = STATES.get(c.host);
	if (!s) {
		s = {
			// an elevated administrator token starts with these three enabled
			enabledPrivileges: new Set([23, 29, 30]),
			priorityClass: 2,
			priorityBoostDisabled: 0,
			ioPriority: 2,
			// DEP opt-in policy: a program that did not ask for DEP runs with execution allowed
			executeFlags: 0x2,
			quota: { min: 204800, max: 1413120 },
			cookie: (Math.floor(Math.random() * 0xffff_fffe) + 1) >>> 0,
			handleFlags: new Map(),
			activityIds: new Map(),
			nextRegHandle: 0x6a70_0000_0000_0001n,
			defaultLocale: { user: 0x409, system: 0x409 },
			uiLanguage: 0x409,
			timerResolution: 156250,
			genericTables: new Map(),
			dirCursors: new Map(),
			sections: new Map(),
			views: new Map(),
			bootStatus: new Map(),
			wnf: new Map(),
			systemRoot: 0,
		};
		STATES.set(c.host, s);
	}
	return s;
};

// ---------------------------------------------------------------------------
// counted strings and output helpers

// UNICODE_STRING { USHORT Length; USHORT MaximumLength; PWSTR Buffer; }
export function readUnicodeString(c: CoverageCall, p: number): string {
	if (p === 0) return '';
	const len = c.mem.readU16(p) >>> 1;
	const buf = c.x64 ? Number(c.mem.readU64(p + 8)) : c.mem.readU32(p + 4);
	if (len === 0 || buf === 0) return '';
	let s = '';
	for (let i = 0; i < len; i++) s += String.fromCharCode(c.mem.readU16(buf + i * 2));
	return s;
}

// ANSI_STRING / OEM_STRING bytes
const readCountedBytes = (c: CoverageCall, p: number): Uint8Array => {
	if (p === 0) return new Uint8Array(0);
	const len = c.mem.readU16(p);
	const buf = c.mem.readU32(p + 4);
	if (len === 0 || buf === 0) return new Uint8Array(0);
	return c.mem.readBytes(buf, len).slice();
};

const allocUnicodeString = (c: CoverageCall, p: number, text: string): void => {
	const buf = c.allocStr(text, true);
	c.mem.writeU16(p, (text.length * 2) & 0xffff);
	c.mem.writeU16(p + 2, ((text.length + 1) * 2) & 0xffff);
	c.mem.writeU32(p + 4, buf);
};

// copies text into a caller buffer UNICODE_STRING; STATUS_BUFFER_TOO_SMALL when it does not fit
const fillUnicodeString = (c: CoverageCall, p: number, text: string): number => {
	const bytes = text.length * 2;
	const max = c.mem.readU16(p + 2);
	const buf = c.mem.readU32(p + 4);
	if (bytes > max || buf === 0) return STATUS_BUFFER_TOO_SMALL;
	for (let i = 0; i < text.length; i++) c.mem.writeU16(buf + i * 2, text.charCodeAt(i));
	if (bytes + 2 <= max) c.mem.writeU16(buf + bytes, 0);
	c.mem.writeU16(p, bytes);
	return STATUS_SUCCESS;
};

const writeWide = (c: CoverageCall, p: number, text: string): void => {
	for (let i = 0; i < text.length; i++) c.mem.writeU16(p + i * 2, text.charCodeAt(i));
};

// Nt*Information convention: ReturnLength always gets the size needed
const putInfo = (
	c: CoverageCall,
	buf: number,
	len: number,
	pRet: number,
	need: number,
	fill: (p: number) => void
): number => {
	if (pRet !== 0) c.mem.writeU32(pRet, need);
	if (len < need) return STATUS_INFO_LENGTH_MISMATCH;
	if (buf === 0) return STATUS_ACCESS_VIOLATION;
	fill(buf);
	return STATUS_SUCCESS;
};

const writeIosb = (c: CoverageCall, p: number, status: number, info: number): void => {
	if (p === 0) return;
	c.mem.writeU32(p, status >>> 0);
	c.mem.writeU32(p + 4, info >>> 0);
};

const isCurrentProcess = (c: CoverageCall, h: number): boolean =>
	h === CURRENT_PROCESS || c.host.openProcessHandles.get(h) === c.host.pid;

// OBJECT_ATTRIBUTES (x86): Length, RootDirectory, ObjectName, Attributes, SecurityDescriptor, SQOS
const objectName = (c: CoverageCall, oa: number): { name: string; root: number; attributes: number } => {
	if (oa === 0) return { name: '', root: 0, attributes: 0 };
	return {
		name: readUnicodeString(c, c.mem.readU32(oa + 8)),
		root: c.mem.readU32(oa + 4),
		attributes: c.mem.readU32(oa + 12),
	};
};

interface BridgeView {
	tryDispatch(fn: string, args: readonly number[]): Promise<{ returnValue: number; stackBytes: number } | null>;
}
// the ported syscall bridge is a lazily built private member of Win32HleSubsystem
const bridgeOf = (c: CoverageCall): BridgeView | null => {
	try {
		return (c.host as unknown as { ntdllBridge?: BridgeView }).ntdllBridge ?? null;
	} catch {
		return null;
	}
};
const viaBridge = async (c: CoverageCall, fn: string, args: readonly number[]): Promise<number | null> => {
	const b = bridgeOf(c);
	if (!b) return null;
	const r = await b.tryDispatch(fn, args);
	return r ? r.returnValue >>> 0 : null;
};

// main image path (C:\...\app.exe) as kernel32 reports it
const mainImagePath = async (c: CoverageCall): Promise<string> => {
	const buf = c.scratch(1040);
	try {
		const n = await c.callHle('kernel32.dll', 'GetModuleFileNameW', [0, buf, 520]);
		return n > 0 ? c.mem.readWString(buf, 520) : '';
	} finally {
		c.mem.heapFree(buf);
	}
};

// C:\x -> \Device\HarddiskVolume1\x, the drive device names the object manager seeds
export function ntDevicePath(win: string): string {
	const m = /^([A-Za-z]):(.*)$/.exec(win);
	if (m) {
		const letter = m[1].toUpperCase();
		const dev = letter === 'C' ? '\\Device\\HarddiskVolume1' : `\\Device\\Drive_${letter}`;
		const rest = m[2];
		return rest === '' ? dev : dev + (rest.startsWith('\\') ? rest : `\\${rest}`);
	}
	if (win.startsWith('\\\\')) return `\\Device\\Mup${win.slice(1)}`;
	return win;
}

// ---------------------------------------------------------------------------
// ETW with no trace session listening

def(NT, 'EtwEventRegister', 4, (c) => {
	const p = c.arg(3);
	if (p === 0) return c.ret(87); // ERROR_INVALID_PARAMETER
	const st = stateOf(c);
	c.mem.writeU64(p, st.nextRegHandle);
	st.nextRegHandle += 1n;
	c.ret(ERROR_SUCCESS);
});
// REGHANDLE and TRACEHANDLE are 64-bit: two stack slots on x86
def(NT, 'EtwEventUnregister', 2, (c) => c.ret(ERROR_SUCCESS));
def(NT, 'EtwEventWrite', 5, (c) => c.ret(ERROR_SUCCESS));
def(NT, 'EtwEventWriteTransfer', 7, (c) => c.ret(ERROR_SUCCESS));
def(NT, 'EtwEventEnabled', 3, (c) => c.ret(0));
def(NT, 'EtwEventSetInformation', 5, (c) => c.ret(ERROR_SUCCESS));
def(NT, 'EtwCheckCoverage', 1, (c) => c.ret(0));
// EVENT_ACTIVITY_CTRL_GET_ID 1, SET_ID 2, CREATE_ID 3, GET_SET_ID 4, CREATE_SET_ID 5
def(NT, 'EtwEventActivityIdControl', 2, (c) => {
	const [code, p] = [c.arg(0), c.arg(1)];
	if (p === 0 || code < 1 || code > 5) return c.ret(87);
	const st = stateOf(c);
	const tid = c.mem.readU32(TEB_ADDR + 0x24);
	const cur = st.activityIds.get(tid) ?? new Uint8Array(16);
	const fresh = (): Uint8Array => {
		const g = new Uint8Array(16);
		for (let i = 0; i < 16; i++) g[i] = Math.floor(Math.random() * 256);
		g[7] = (g[7] & 0x0f) | 0x40;
		g[8] = (g[8] & 0x3f) | 0x80;
		return g;
	};
	const given = c.mem.readBytes(p, 16).slice();
	if (code === 1) c.mem.writeBytes(p, cur);
	else if (code === 2) st.activityIds.set(tid, given);
	else if (code === 3) c.mem.writeBytes(p, fresh());
	else if (code === 4) {
		st.activityIds.set(tid, given);
		c.mem.writeBytes(p, cur);
	} else {
		st.activityIds.set(tid, fresh());
		c.mem.writeBytes(p, cur);
	}
	c.ret(ERROR_SUCCESS);
});
// TRACE_GUID_REGISTRATION { LPCGUID Guid; HANDLE RegHandle; }
def(NT, 'EtwRegisterTraceGuidsW', 8, (c) => {
	const [count, regs, pHandle] = [c.arg(3), c.arg(4), c.arg(7)];
	if (pHandle === 0) return c.ret(87);
	const st = stateOf(c);
	for (let i = 0; i < count && regs !== 0; i++) c.mem.writeU32(regs + i * 8 + 4, (0x6a71_0000 + i + 1) >>> 0);
	c.mem.writeU64(pHandle, st.nextRegHandle);
	st.nextRegHandle += 1n;
	c.ret(ERROR_SUCCESS);
});
def(NT, 'EtwUnregisterTraceGuids', 2, (c) => c.ret(ERROR_SUCCESS));
def(NT, 'EtwGetTraceLoggerHandle', 1, (c) => {
	c.mem.setLastError(ERROR_INVALID_HANDLE);
	c.ret64(0xffff_ffff_ffff_ffffn);
});
def(NT, ['EtwGetTraceEnableLevel', 'EtwGetTraceEnableFlags'], 2, (c) => {
	c.mem.setLastError(ERROR_INVALID_HANDLE);
	c.ret(0);
});
def(NT, 'EtwLogTraceEvent', 3, (c) => c.ret(ERROR_INVALID_HANDLE));
// TraceMessage is varargs, so the caller pops
defCdecl(NT, 'EtwTraceMessage', (c) => c.ret(ERROR_INVALID_HANDLE));

// ---------------------------------------------------------------------------
// SQM telemetry: the user never opted in, so no session exists and data points are dropped

def(NT, 'WinSqmEventEnabled', 2, (c) => c.ret(0));
def(NT, 'WinSqmStartSession', 3, (c) => c.ret(0xffff_ffff));
def(NT, 'WinSqmEndSession', 1, (c) => c.ret(STATUS_SUCCESS));
def(NT, ['WinSqmSetString', 'WinSqmSetIfMaxDWORD'], 3, (c) => c.ret(0));
def(NT, 'WinSqmAddToStream', 4, (c) => c.ret(0));
def(NT, 'WinSqmAddToStreamEx', 5, (c) => c.ret(0));

// ---------------------------------------------------------------------------
// large integers

def(NT, 'RtlExtendedIntegerMultiply', 3, (c) => c.ret64(BigInt.asIntN(64, c.arg64(0)) * BigInt(c.argI(2))));
def(NT, 'RtlEnlargedUnsignedMultiply', 2, (c) => c.ret64(BigInt(c.arg(0)) * BigInt(c.arg(1))));
def(NT, 'RtlLargeIntegerAdd', 4, (c) => c.ret64(c.arg64(0) + c.arg64(2)));
def(NT, 'RtlConvertLongToLargeInteger', 1, (c) => c.ret64(BigInt(c.argI(0))));
def(NT, 'RtlConvertUlongToLargeInteger', 1, (c) => c.ret64(BigInt(c.arg(0))));
def(NT, 'RtlExtendedLargeIntegerDivide', 4, (c) => {
	const [a, b, pRem] = [c.arg64(0), BigInt(c.arg(2)), c.arg(3)];
	if (b === 0n) return c.ret64(0n);
	if (pRem !== 0) c.mem.writeU32(pRem, Number(a % b) >>> 0);
	c.ret64(a / b);
});
def(NT, 'RtlFindLeastSignificantBit', 2, (c) => {
	const v = c.arg64(0);
	if (v === 0n) return c.ret(0xffff_ffff);
	let i = 0;
	while (((v >> BigInt(i)) & 1n) === 0n) i++;
	c.ret(i);
});
def(NT, 'RtlNumberOfSetBitsUlongPtr', 1, (c) => {
	let v = c.arg(0);
	let n = 0;
	while (v) {
		n += v & 1;
		v >>>= 1;
	}
	c.ret(n);
});

// ---------------------------------------------------------------------------
// SIDs: Revision, SubAuthorityCount, IdentifierAuthority[6] (big endian), SubAuthority[]

const sidValid = (c: CoverageCall, p: number): boolean => p !== 0 && c.mem.readU8(p) === 1 && c.mem.readU8(p + 1) <= 15;
const sidLen = (c: CoverageCall, p: number): number => 8 + 4 * c.mem.readU8(p + 1);

export function sidToString(c: CoverageCall, p: number): string {
	const n = c.mem.readU8(p + 1);
	const ia = [0, 1, 2, 3, 4, 5].map((i) => c.mem.readU8(p + 2 + i));
	const auth =
		ia[0] || ia[1]
			? `0x${ia.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('')}`
			: String(((ia[2] << 24) >>> 0) + (ia[3] << 16) + (ia[4] << 8) + ia[5]);
	let s = `S-1-${auth}`;
	for (let i = 0; i < n; i++) s += `-${c.mem.readU32(p + 8 + i * 4)}`;
	return s;
}

def(NT, 'RtlCopySid', 3, (c) => {
	const [len, dst, src] = [c.arg(0), c.arg(1), c.arg(2)];
	if (!sidValid(c, src)) return c.ret(STATUS_INVALID_SID);
	const n = sidLen(c, src);
	if (len < n) return c.ret(STATUS_BUFFER_TOO_SMALL);
	c.mem.copyBlock(dst, src, n);
	c.ret(STATUS_SUCCESS);
});
def(NT, 'RtlConvertSidToUnicodeString', 3, (c) => {
	const [us, sid, alloc] = [c.arg(0), c.arg(1), c.arg(2) & 0xff];
	if (!sidValid(c, sid)) return c.ret(STATUS_INVALID_SID);
	const text = sidToString(c, sid);
	if (alloc) {
		allocUnicodeString(c, us, text);
		return c.ret(STATUS_SUCCESS);
	}
	c.ret(fillUnicodeString(c, us, text) === STATUS_SUCCESS ? STATUS_SUCCESS : STATUS_BUFFER_OVERFLOW);
});
// service SIDs are S-1-5-80 followed by the SHA-1 of the upper-cased name as five little-endian DWORDs
def(NT, 'RtlCreateServiceSid', 3, async (c) => {
	const [pName, sid, pLen] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pName === 0 || pLen === 0) return c.ret(STATUS_INVALID_PARAMETER);
	const have = c.mem.readU32(pLen);
	c.mem.writeU32(pLen, 28);
	if (sid === 0 || have < 28) return c.ret(STATUS_BUFFER_TOO_SMALL);
	const name = readUnicodeString(c, pName).toUpperCase();
	const bytes = new Uint8Array(name.length * 2);
	for (let i = 0; i < name.length; i++) {
		bytes[i * 2] = name.charCodeAt(i) & 0xff;
		bytes[i * 2 + 1] = name.charCodeAt(i) >> 8;
	}
	const hash = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-1', bytes));
	c.mem.writeBytes(sid, new Uint8Array([1, 5, 0, 0, 0, 0, 0, 5, 80, 0, 0, 0]));
	c.mem.writeBytes(sid + 12, hash);
	c.mem.writeU8(sid + 1, 6);
	c.ret(STATUS_SUCCESS);
});

// ---------------------------------------------------------------------------
// ACLs: AclRevision, Sbz1, AclSize, AceCount, Sbz2, then ACEs (AceType, AceFlags, AceSize, ...)

const acePtr = (c: CoverageCall, acl: number, idx: number): number => {
	let p = acl + 8;
	for (let i = 0; i < idx; i++) p += c.mem.readU16(p + 2) || 4;
	return p;
};
const aclUsed = (c: CoverageCall, acl: number): number => acePtr(c, acl, c.mem.readU16(acl + 4)) - acl;

def(NT, 'RtlCreateAcl', 3, (c) => {
	const [acl, len, rev] = [c.arg(0), c.arg(1), c.arg(2)];
	if (rev < 2 || rev > 4 || len > 0xffff) return c.ret(STATUS_INVALID_PARAMETER);
	if (len < 8) return c.ret(STATUS_BUFFER_TOO_SMALL);
	c.mem.writeU8(acl, rev);
	c.mem.writeU8(acl + 1, 0);
	c.mem.writeU16(acl + 2, len & ~3);
	c.mem.writeU16(acl + 4, 0);
	c.mem.writeU16(acl + 6, 0);
	c.ret(STATUS_SUCCESS);
});
def(NT, 'RtlAddAce', 5, (c) => {
	const [acl, rev, start, list, len] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (acl === 0 || list === 0) return c.ret(STATUS_INVALID_PARAMETER);
	const count = c.mem.readU16(acl + 4);
	const used = aclUsed(c, acl);
	if (used + len > c.mem.readU16(acl + 2)) return c.ret(STATUS_BUFFER_TOO_SMALL);
	let added = 0;
	for (let p = list; p < list + len; p += c.mem.readU16(p + 2) || len) added++;
	const at = acePtr(c, acl, start === 0xffff_ffff || start > count ? count : start);
	const tail = c.mem.readBytes(at, acl + used - at).slice();
	c.mem.copyBlock(at, list, len);
	c.mem.writeBytes(at + len, tail);
	c.mem.writeU16(acl + 4, count + added);
	if (rev > c.mem.readU8(acl)) c.mem.writeU8(acl, rev);
	c.ret(STATUS_SUCCESS);
});
const appendAllowedAce = (c: CoverageCall, acl: number, flags: number, mask: number, sid: number): number => {
	if (acl === 0) return STATUS_INVALID_PARAMETER;
	if (!sidValid(c, sid)) return STATUS_INVALID_SID;
	const size = 8 + sidLen(c, sid);
	const used = aclUsed(c, acl);
	if (used + size > c.mem.readU16(acl + 2)) return STATUS_ALLOTTED_SPACE_EXCEEDED;
	const p = acl + used;
	c.mem.writeU8(p, 0); // ACCESS_ALLOWED_ACE_TYPE
	c.mem.writeU8(p + 1, flags);
	c.mem.writeU16(p + 2, size);
	c.mem.writeU32(p + 4, mask);
	c.mem.copyBlock(p + 8, sid, size - 8);
	c.mem.writeU16(acl + 4, c.mem.readU16(acl + 4) + 1);
	return STATUS_SUCCESS;
};
def(NT, 'RtlAddAccessAllowedAce', 4, (c) => c.ret(appendAllowedAce(c, c.arg(0), 0, c.arg(2), c.arg(3))));
def(NT, 'RtlAddAccessAllowedAceEx', 5, (c) =>
	c.ret(appendAllowedAce(c, c.arg(0), c.arg(2) & 0xff, c.arg(3), c.arg(4)))
);
// GENERIC_MAPPING: GenericRead, GenericWrite, GenericExecute, GenericAll
def(NT, 'RtlMapGenericMask', 2, (c) => {
	const [pm, map] = [c.arg(0), c.arg(1)];
	if (pm !== 0 && map !== 0) {
		let m = c.mem.readU32(pm);
		const gens: Array<[number, number]> = [
			[0x8000_0000, 0],
			[0x4000_0000, 4],
			[0x2000_0000, 8],
			[0x1000_0000, 12],
		];
		for (const [bit, off] of gens) if (m & bit) m = (m & ~bit) | c.mem.readU32(map + off);
		c.mem.writeU32(pm, m >>> 0);
	}
	c.ret(0);
});

// ---------------------------------------------------------------------------
// security descriptors (absolute: pointers; self-relative: offsets from the start)

const SE_OWNER_DEFAULTED = 0x0001;
const SE_DACL_PRESENT = 0x0004;
const SE_DACL_DEFAULTED = 0x0008;
const SE_SELF_RELATIVE = 0x8000;

const sdField = (c: CoverageCall, sd: number, off: number): number => {
	const v = c.mem.readU32(sd + off);
	if (v === 0) return 0;
	return c.mem.readU16(sd + 2) & SE_SELF_RELATIVE ? sd + v : v;
};
const sdCheck = (c: CoverageCall, sd: number, needAbsolute: boolean): number => {
	if (sd === 0) return STATUS_INVALID_SECURITY_DESCR;
	if (c.mem.readU8(sd) !== 1) return STATUS_UNKNOWN_REVISION;
	if (needAbsolute && c.mem.readU16(sd + 2) & SE_SELF_RELATIVE) return STATUS_INVALID_SECURITY_DESCR;
	return STATUS_SUCCESS;
};

def(NT, 'RtlCreateSecurityDescriptor', 2, (c) => {
	const [sd, rev] = [c.arg(0), c.arg(1)];
	if (rev !== 1) return c.ret(STATUS_UNKNOWN_REVISION);
	c.mem.zero(sd, 20);
	c.mem.writeU8(sd, 1);
	c.ret(STATUS_SUCCESS);
});
def(NT, 'RtlSetDaclSecurityDescriptor', 4, (c) => {
	const [sd, present, dacl, defaulted] = [c.arg(0), c.arg(1) & 0xff, c.arg(2), c.arg(3) & 0xff];
	const st = sdCheck(c, sd, true);
	if (st !== STATUS_SUCCESS) return c.ret(st);
	let ctl = c.mem.readU16(sd + 2);
	if (!present) {
		c.mem.writeU16(sd + 2, ctl & ~SE_DACL_PRESENT);
		return c.ret(STATUS_SUCCESS);
	}
	ctl = (ctl | SE_DACL_PRESENT) & ~SE_DACL_DEFAULTED;
	if (defaulted) ctl |= SE_DACL_DEFAULTED;
	c.mem.writeU16(sd + 2, ctl);
	c.mem.writeU32(sd + 16, dacl);
	c.ret(STATUS_SUCCESS);
});
def(NT, 'RtlGetDaclSecurityDescriptor', 4, (c) => {
	const [sd, pPresent, pDacl, pDefaulted] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const st = sdCheck(c, sd, false);
	if (st !== STATUS_SUCCESS) return c.ret(st);
	const ctl = c.mem.readU16(sd + 2);
	const present = (ctl & SE_DACL_PRESENT) !== 0;
	if (pPresent !== 0) c.mem.writeU8(pPresent, present ? 1 : 0);
	if (present) {
		if (pDacl !== 0) c.mem.writeU32(pDacl, sdField(c, sd, 16));
		if (pDefaulted !== 0) c.mem.writeU8(pDefaulted, ctl & SE_DACL_DEFAULTED ? 1 : 0);
	}
	c.ret(STATUS_SUCCESS);
});
def(NT, 'RtlSetOwnerSecurityDescriptor', 3, (c) => {
	const [sd, owner, defaulted] = [c.arg(0), c.arg(1), c.arg(2) & 0xff];
	const st = sdCheck(c, sd, true);
	if (st !== STATUS_SUCCESS) return c.ret(st);
	const ctl = c.mem.readU16(sd + 2) & ~SE_OWNER_DEFAULTED;
	c.mem.writeU16(sd + 2, defaulted ? ctl | SE_OWNER_DEFAULTED : ctl);
	c.mem.writeU32(sd + 4, owner);
	c.ret(STATUS_SUCCESS);
});
def(NT, 'RtlLengthSecurityDescriptor', 1, (c) => {
	const sd = c.arg(0);
	if (sd === 0) return c.ret(0);
	let n = 20;
	const owner = sdField(c, sd, 4);
	const group = sdField(c, sd, 8);
	if (owner) n += sidLen(c, owner);
	if (group) n += sidLen(c, group);
	for (const off of [12, 16]) {
		const acl = sdField(c, sd, off);
		if (acl) n += c.mem.readU16(acl + 2);
	}
	c.ret(n);
});

// self-relative descriptor for the requested parts: owner and group Administrators,
// DACL granting Everyone full access (the same answer advapi32 GetFileSecurity gives)
const defaultSelfRelativeSd = (info: number): Uint8Array => {
	const admins = sidBytes('S-1-5-32-544')!;
	const everyone = sidBytes('S-1-1-0')!;
	const aceLen = 8 + everyone.length;
	const aclLen = 8 + aceLen;
	const withOwner = (info & 1) !== 0;
	const withGroup = (info & 2) !== 0;
	const withDacl = (info & 4) !== 0;
	const total = 20 + (withOwner ? admins.length : 0) + (withGroup ? admins.length : 0) + (withDacl ? aclLen : 0);
	const b = new Uint8Array(total);
	const dv = new DataView(b.buffer);
	b[0] = 1;
	dv.setUint16(2, SE_SELF_RELATIVE | (withDacl ? SE_DACL_PRESENT : 0), true);
	let pos = 20;
	if (withOwner) {
		dv.setUint32(4, pos, true);
		b.set(admins, pos);
		pos += admins.length;
	}
	if (withGroup) {
		dv.setUint32(8, pos, true);
		b.set(admins, pos);
		pos += admins.length;
	}
	if (withDacl) {
		dv.setUint32(16, pos, true);
		b[pos] = 2;
		dv.setUint16(pos + 2, aclLen, true);
		dv.setUint16(pos + 4, 1, true);
		b[pos + 9] = 3; // OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE
		dv.setUint16(pos + 10, aceLen, true);
		dv.setUint32(pos + 12, 0x1f01ff, true);
		b.set(everyone, pos + 16);
	}
	return b;
};
def(NT, both('QuerySecurityObject'), 5, (c) => {
	const [h, info, sd, len, pNeed] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (h === 0) return c.ret(STATUS_INVALID_HANDLE);
	const bytes = defaultSelfRelativeSd(info);
	if (pNeed !== 0) c.mem.writeU32(pNeed, bytes.length);
	if (sd === 0 || len < bytes.length) return c.ret(STATUS_BUFFER_TOO_SMALL);
	c.mem.writeBytes(sd, bytes);
	c.ret(STATUS_SUCCESS);
});
def(NT, both('SetSecurityObject'), 3, (c) =>
	c.ret(c.arg(0) === 0 ? STATUS_INVALID_HANDLE : c.arg(2) === 0 ? STATUS_ACCESS_VIOLATION : STATUS_SUCCESS)
);
// TokenSessionId (12) needs the TCB privilege, which no user token holds
def(NT, both('SetInformationToken'), 4, (c) =>
	c.ret(c.arg(0) === 0 ? STATUS_INVALID_HANDLE : c.arg(1) === 12 ? STATUS_PRIVILEGE_NOT_HELD : STATUS_SUCCESS)
);

// ---------------------------------------------------------------------------
// privileges of the elevated administrator token the session runs with

// LUIDs an elevated administrator holds; the rest (create token, TCB, audit, ...) are absent
const HELD_PRIVILEGES = new Set([
	5, 8, 9, 10, 11, 12, 13, 14, 15, 17, 18, 19, 20, 22, 23, 24, 25, 28, 29, 30, 33, 34, 35, 36,
]);

def(NT, 'RtlAdjustPrivilege', 4, (c) => {
	const [priv, enable, , pWas] = [c.arg(0), c.arg(1) & 0xff, c.arg(2), c.arg(3)];
	if (priv < 2 || priv > 36) return c.ret(STATUS_NO_SUCH_PRIVILEGE);
	if (!HELD_PRIVILEGES.has(priv)) return c.ret(STATUS_PRIVILEGE_NOT_HELD);
	const st = stateOf(c);
	if (pWas !== 0) c.mem.writeU8(pWas, st.enabledPrivileges.has(priv) ? 1 : 0);
	if (enable) st.enabledPrivileges.add(priv);
	else st.enabledPrivileges.delete(priv);
	c.ret(STATUS_SUCCESS);
});
// TOKEN_PRIVILEGES { ULONG PrivilegeCount; LUID_AND_ATTRIBUTES Privileges[] (12 bytes each) }
def(NT, both('AdjustPrivilegesToken'), 6, (c) => {
	const [h, disableAll, newState, bufLen, prev, pRet] = [
		c.arg(0),
		c.arg(1) & 0xff,
		c.arg(2),
		c.arg(3),
		c.arg(4),
		c.arg(5),
	];
	if (h === 0) return c.ret(STATUS_INVALID_HANDLE);
	const st = stateOf(c);
	const changes: Array<[number, boolean]> = [];
	let notAll = false;
	if (disableAll) {
		for (const p of st.enabledPrivileges) changes.push([p, false]);
	} else {
		if (newState === 0) return c.ret(STATUS_INVALID_PARAMETER);
		const n = c.mem.readU32(newState);
		for (let i = 0; i < n; i++) {
			const e = newState + 4 + i * 12;
			const luid = c.mem.readU32(e);
			const attrs = c.mem.readU32(e + 8);
			if (c.mem.readU32(e + 4) !== 0 || !HELD_PRIVILEGES.has(luid)) {
				notAll = true;
				continue;
			}
			const on = (attrs & 2) !== 0 && (attrs & 4) === 0; // SE_PRIVILEGE_ENABLED, not SE_PRIVILEGE_REMOVED
			if (on !== st.enabledPrivileges.has(luid)) changes.push([luid, on]);
		}
	}
	const need = 4 + changes.length * 12;
	if (prev !== 0) {
		if (pRet !== 0) c.mem.writeU32(pRet, need);
		if (bufLen < need) return c.ret(STATUS_BUFFER_TOO_SMALL);
		c.mem.writeU32(prev, changes.length);
		changes.forEach(([luid, on], i) => {
			const e = prev + 4 + i * 12;
			c.mem.writeU32(e, luid);
			c.mem.writeU32(e + 4, 0);
			c.mem.writeU32(e + 8, on ? 0 : 2); // the state before this call
		});
	}
	for (const [luid, on] of changes) {
		if (on) st.enabledPrivileges.add(luid);
		else st.enabledPrivileges.delete(luid);
	}
	c.ret(notAll ? STATUS_NOT_ALL_ASSIGNED : STATUS_SUCCESS);
});
// no thread impersonates except through the bridge, which owns the current thread's token
def(NT, both('OpenThreadToken'), 4, async (c) => {
	const [h, access, self, ph] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (h === CURRENT_THREAD) {
		const r = await viaBridge(c, 'NtOpenThreadToken', [h, access, self, ph]);
		if (r !== null) return c.ret(r);
	}
	c.ret(h === 0 ? STATUS_INVALID_HANDLE : STATUS_NO_TOKEN);
});

// ---------------------------------------------------------------------------
// process and thread information

// classes the bridge answers from its process state for the current process
const BRIDGE_QUERY_PROCESS = new Set([0, 7, 12, 24, 26, 29]);
const BRIDGE_SET_PROCESS = new Set([12, 14, 29]);

// SECTION_IMAGE_INFORMATION (48 bytes on x86) from the PE headers of the main image
const writeImageInformation = (c: CoverageCall, p: number): void => {
	c.mem.zero(p, 48);
	const base = c.mem.readU32(PEB_ADDR + 8);
	if (base === 0 || c.mem.readU16(base) !== 0x5a4d) return;
	const nt = base + c.mem.readU32(base + 0x3c);
	if (c.mem.readU32(nt) !== 0x4550) return;
	const fh = nt + 4;
	const opt = nt + 24;
	c.mem.writeU32(p, (base + c.mem.readU32(opt + 16)) >>> 0); // TransferAddress
	c.mem.writeU32(p + 8, c.mem.readU32(opt + 72)); // MaximumStackSize (SizeOfStackReserve)
	c.mem.writeU32(p + 12, c.mem.readU32(opt + 76)); // CommittedStackSize
	c.mem.writeU32(p + 16, c.mem.readU16(opt + 68)); // SubSystemType
	c.mem.writeU16(p + 20, c.mem.readU16(opt + 50)); // SubSystemMinorVersion
	c.mem.writeU16(p + 22, c.mem.readU16(opt + 48)); // SubSystemMajorVersion
	c.mem.writeU16(p + 28, c.mem.readU16(fh + 18)); // ImageCharacteristics
	c.mem.writeU16(p + 30, c.mem.readU16(opt + 70)); // DllCharacteristics
	c.mem.writeU16(p + 32, c.mem.readU16(fh)); // Machine
	c.mem.writeU8(p + 34, c.mem.readU32(opt + 4) !== 0 ? 1 : 0); // ImageContainsCode
	c.mem.writeU32(p + 36, c.mem.readU32(opt + 112)); // LoaderFlags
	c.mem.writeU32(p + 40, c.mem.readU32(opt + 56)); // ImageFileSize (SizeOfImage)
	c.mem.writeU32(p + 44, c.mem.readU32(opt + 64)); // CheckSum
};

def(NT, both('QueryInformationProcess'), 5, async (c) => {
	const [h, cls, buf, len, pRet] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const st = stateOf(c);
	if (!isCurrentProcess(c, h)) {
		const pid = c.host.openProcessHandles.get(h);
		if (pid === undefined) return c.ret(STATUS_INVALID_HANDLE);
		// another process: its id is known, its address space is not ours to describe
		if (cls !== 0) return c.ret(STATUS_ACCESS_DENIED);
		return c.ret(
			putInfo(c, buf, len, pRet, 24, (p) => {
				c.mem.zero(p, 24);
				c.mem.writeU32(p + 8, 0x0f);
				c.mem.writeU32(p + 12, 8);
				c.mem.writeU32(p + 16, pid);
			})
		);
	}
	if (BRIDGE_QUERY_PROCESS.has(cls)) {
		const r = await viaBridge(c, 'NtQueryInformationProcess', [CURRENT_PROCESS, cls, buf, len, pRet]);
		if (r !== null) return c.ret(r);
	}
	const u32 = (v: number) => (p: number) => c.mem.writeU32(p, v >>> 0);
	switch (cls) {
		case 0: // ProcessBasicInformation, when the bridge is unavailable
			return c.ret(
				putInfo(c, buf, len, pRet, 24, (p) => {
					c.mem.zero(p, 24);
					c.mem.writeU32(p, STATUS_PENDING_EXIT);
					c.mem.writeU32(p + 4, PEB_ADDR);
					c.mem.writeU32(p + 8, 0x0f);
					c.mem.writeU32(p + 12, 8);
					c.mem.writeU32(p + 16, c.host.pid);
				})
			);
		case 1: // ProcessQuotaLimits
			return c.ret(
				putInfo(c, buf, len, pRet, 32, (p) => {
					c.mem.zero(p, 32);
					c.mem.writeU32(p + 8, st.quota.min);
					c.mem.writeU32(p + 12, st.quota.max);
				})
			);
		case 2: // ProcessIoCounters
			return c.ret(putInfo(c, buf, len, pRet, 48, (p) => c.mem.zero(p, 48)));
		case 3: {
			// ProcessVmCounters, or VM_COUNTERS_EX with PrivateUsage when the buffer has room
			const need = len >= 48 ? 48 : 44;
			const ws = Math.min(c.mem.byteLength, 0x7fff_f000) >>> 0;
			return c.ret(
				putInfo(c, buf, len, pRet, need, (p) => {
					const vals = [
						ws * 2,
						ws * 2,
						Math.floor(ws / 4096),
						ws,
						ws,
						0x10000,
						0x10000,
						0x4000,
						0x4000,
						ws,
						ws,
					];
					vals.forEach((v, i) => c.mem.writeU32(p + i * 4, v >>> 0));
					if (need === 48) c.mem.writeU32(p + 44, ws);
				})
			);
		}
		case 4: // ProcessTimes: KERNEL_USER_TIMES
			return c.ret(
				putInfo(c, buf, len, pRet, 32, (p) => {
					c.mem.writeU64(p, msToFileTime(START_MS));
					c.mem.writeU64(p + 8, 0n);
					c.mem.writeU64(p + 16, 0n);
					c.mem.writeU64(p + 24, BigInt(Date.now() - START_MS) * 10000n);
				})
			);
		case 18: // ProcessPriorityClass { BOOLEAN Foreground; UCHAR PriorityClass; }
			return c.ret(
				putInfo(c, buf, len, pRet, 2, (p) => {
					c.mem.writeU8(p, 0);
					c.mem.writeU8(p + 1, st.priorityClass);
				})
			);
		case 20: // ProcessHandleCount
			return c.ret(
				putInfo(
					c,
					buf,
					len,
					pRet,
					4,
					u32(c.host.kernel.objectManager.handles.list().length + c.host.fileHandles.size)
				)
			);
		case 22: // ProcessPriorityBoost
			return c.ret(putInfo(c, buf, len, pRet, 4, u32(st.priorityBoostDisabled)));
		case 23: {
			// ProcessDeviceMap query: DriveMap then DriveType[32]
			const drives = c.host.kernel.objectManager.listDrives();
			return c.ret(
				putInfo(c, buf, len, pRet, 36, (p) => {
					c.mem.zero(p, 36);
					let map = 0;
					for (const d of drives) {
						const i = d.letter.charCodeAt(0) - 65;
						if (i < 0 || i > 25) continue;
						map |= 1 << i;
						c.mem.writeU8(p + 4 + i, 3); // DRIVE_FIXED
					}
					c.mem.writeU32(p, map >>> 0);
				})
			);
		}
		case 27: // ProcessImageFileName: \Device\HarddiskVolume1\...
		case 43: {
			// ProcessImageFileNameWin32: C:\...
			const win = await mainImagePath(c);
			const name = cls === 27 ? ntDevicePath(win) : win;
			const need = 8 + (name.length + 1) * 2;
			return c.ret(
				putInfo(c, buf, len, pRet, need, (p) => {
					c.mem.writeU16(p, name.length * 2);
					c.mem.writeU16(p + 2, (name.length + 1) * 2);
					c.mem.writeU32(p + 4, p + 8);
					c.mem.writeWString(p + 8, name, name.length + 1);
				})
			);
		}
		case 30: // ProcessDebugObjectHandle: no debugger is attached
			if (len >= 4 && buf !== 0) c.mem.writeU32(buf, 0);
			if (pRet !== 0) c.mem.writeU32(pRet, 4);
			return c.ret(len < 4 ? STATUS_INFO_LENGTH_MISMATCH : STATUS_PORT_NOT_SET);
		case 31: // ProcessDebugFlags: NoDebugInherit is TRUE when nothing debugs the process
			return c.ret(putInfo(c, buf, len, pRet, 4, u32(1)));
		case 33: // ProcessIoPriority
			return c.ret(putInfo(c, buf, len, pRet, 4, u32(st.ioPriority)));
		case 34: // ProcessExecuteFlags
			return c.ret(putInfo(c, buf, len, pRet, 4, u32(st.executeFlags)));
		case 36: // ProcessCookie
			return c.ret(putInfo(c, buf, len, pRet, 4, u32(st.cookie)));
		case 37: // ProcessImageInformation
			return c.ret(putInfo(c, buf, len, pRet, 48, (p) => writeImageInformation(c, p)));
		case 39: // ProcessLUIDDeviceMapsEnabled
			return c.ret(putInfo(c, buf, len, pRet, 4, u32(0)));
		case 61: // ProcessProtectionInformation: PS_PROTECTION, not protected
			return c.ret(putInfo(c, buf, len, pRet, 1, (p) => c.mem.writeU8(p, 0)));
		default:
			return c.ret(STATUS_INVALID_INFO_CLASS);
	}
});
const STATUS_PENDING_EXIT = 0x103; // STATUS_PENDING: the process has not exited

def(NT, both('SetInformationProcess'), 4, async (c) => {
	const [h, cls, buf, len] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (!isCurrentProcess(c, h)) {
		return c.ret(c.host.openProcessHandles.has(h) ? STATUS_ACCESS_DENIED : STATUS_INVALID_HANDLE);
	}
	if (BRIDGE_SET_PROCESS.has(cls)) {
		const r = await viaBridge(c, 'NtSetInformationProcess', [CURRENT_PROCESS, cls, buf, len]);
		if (r !== null) return c.ret(r);
	}
	const st = stateOf(c);
	const need = (n: number): boolean => len >= n && buf !== 0;
	switch (cls) {
		case 1: // ProcessQuotaLimits: SetProcessWorkingSetSize
			if (!need(32)) return c.ret(STATUS_INFO_LENGTH_MISMATCH);
			if (c.mem.readU32(buf + 8) !== 0) st.quota.min = c.mem.readU32(buf + 8);
			if (c.mem.readU32(buf + 12) !== 0) st.quota.max = c.mem.readU32(buf + 12);
			return c.ret(STATUS_SUCCESS);
		case 18:
			if (!need(2)) return c.ret(STATUS_INFO_LENGTH_MISMATCH);
			if (c.mem.readU8(buf + 1) > 6) return c.ret(STATUS_INVALID_PARAMETER);
			st.priorityClass = c.mem.readU8(buf + 1);
			return c.ret(STATUS_SUCCESS);
		case 22:
			if (!need(4)) return c.ret(STATUS_INFO_LENGTH_MISMATCH);
			st.priorityBoostDisabled = c.mem.readU32(buf) ? 1 : 0;
			return c.ret(STATUS_SUCCESS);
		case 33:
			if (!need(4)) return c.ret(STATUS_INFO_LENGTH_MISMATCH);
			st.ioPriority = c.mem.readU32(buf);
			return c.ret(STATUS_SUCCESS);
		case 34:
			if (!need(4)) return c.ret(STATUS_INFO_LENGTH_MISMATCH);
			st.executeFlags = c.mem.readU32(buf);
			return c.ret(STATUS_SUCCESS);
		case 9: // ProcessAccessToken
		case 21: // ProcessAffinityMask
		case 12:
		case 14:
		case 29:
			return c.ret(need(4) ? STATUS_SUCCESS : STATUS_INFO_LENGTH_MISMATCH);
		default:
			return c.ret(STATUS_INVALID_INFO_CLASS);
	}
});

const BRIDGE_QUERY_THREAD = new Set([0, 1, 9, 16, 17]);
def(NT, both('QueryInformationThread'), 5, async (c) => {
	const [h, cls, buf, len, pRet] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (h === 0) return c.ret(STATUS_INVALID_HANDLE);
	if (h === CURRENT_THREAD && BRIDGE_QUERY_THREAD.has(cls)) {
		const r = await viaBridge(c, 'NtQueryInformationThread', [h, cls, buf, len, pRet]);
		if (r !== null) return c.ret(r);
	}
	const u32 = (v: number) => (p: number) => c.mem.writeU32(p, v >>> 0);
	switch (cls) {
		case 0: {
			// another thread of this process: its id comes from kernel32, its TEB is not tracked here
			const tid = await c.callHle('kernel32.dll', 'GetThreadId', [h]);
			if (tid === 0) return c.ret(STATUS_INVALID_HANDLE);
			return c.ret(
				putInfo(c, buf, len, pRet, 28, (p) => {
					c.mem.zero(p, 28);
					c.mem.writeU32(p, STATUS_PENDING_EXIT);
					c.mem.writeU32(p + 4, h === CURRENT_THREAD ? TEB_ADDR : 0);
					c.mem.writeU32(p + 8, c.host.pid);
					c.mem.writeU32(p + 12, tid);
					c.mem.writeU32(p + 16, 0x0f);
					c.mem.writeU32(p + 20, 8);
					c.mem.writeU32(p + 24, 8);
				})
			);
		}
		case 12: // ThreadAmILastThread
		case 18: // ThreadBreakOnTermination
		case 20: // ThreadIsTerminated
		case 35: // ThreadSuspendCount
			return c.ret(putInfo(c, buf, len, pRet, 4, u32(0)));
		case 22: // ThreadIoPriority
			return c.ret(putInfo(c, buf, len, pRet, 4, u32(2)));
		case 16: // ThreadIsIoPending
			return c.ret(putInfo(c, buf, len, pRet, 4, u32(0)));
		case 17: // ThreadHideFromDebugger
			return c.ret(putInfo(c, buf, len, pRet, 1, (p) => c.mem.writeU8(p, 0)));
		default:
			return c.ret(STATUS_INVALID_INFO_CLASS);
	}
});
def(NT, both('SetInformationThread'), 4, async (c) => {
	const [h, cls, buf, len] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (h === 0) return c.ret(STATUS_INVALID_HANDLE);
	if (h === CURRENT_THREAD) {
		const r = await viaBridge(c, 'NtSetInformationThread', [h, cls, buf, len]);
		if (r !== null) return c.ret(r);
	}
	// priority, base priority, affinity, impersonation, ideal processor, hide from debugger, I/O priority
	if ([2, 3, 4, 5, 13, 17, 22].includes(cls)) return c.ret(STATUS_SUCCESS);
	c.ret(STATUS_INVALID_INFO_CLASS);
});
def(NT, both('OpenProcess'), 4, async (c) => {
	const [ph, access, , cid] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (ph === 0 || cid === 0) return c.ret(STATUS_INVALID_PARAMETER);
	const pid = c.mem.readU32(cid);
	if (pid === 0) return c.ret(STATUS_INVALID_CID);
	const h = await c.callHle('kernel32.dll', 'OpenProcess', [access, 0, pid]);
	if (h === 0) return c.ret(STATUS_INVALID_CID);
	c.mem.writeU32(ph, h);
	c.ret(STATUS_SUCCESS);
});
// RtlCreateUserThread(Process, SD, CreateSuspended, ZeroBits, MaxStack, CommitStack, Start, Param, PHANDLE, PCLIENT_ID)
def(NT, 'RtlCreateUserThread', 10, async (c) => {
	const [proc, , suspended, , , commit, start, param, ph, pCid] = Array.from({ length: 10 }, (_, i) => c.arg(i));
	if (!isCurrentProcess(c, proc)) return c.ret(STATUS_ACCESS_DENIED);
	const pTid = c.scratch(4);
	try {
		const h = await c.callHle('kernel32.dll', 'CreateThread', [
			0,
			commit,
			start,
			param,
			suspended & 0xff ? 4 : 0,
			pTid,
		]);
		if (h === 0) return c.ret(STATUS_UNSUCCESSFUL);
		if (ph !== 0) c.mem.writeU32(ph, h);
		if (pCid !== 0) {
			c.mem.writeU32(pCid, c.host.pid);
			c.mem.writeU32(pCid + 4, c.mem.readU32(pTid));
		}
		c.ret(STATUS_SUCCESS);
	} finally {
		c.mem.heapFree(pTid);
	}
});
// kernel32 events take ResetEvent; the previous state is read with a zero-timeout wait,
// which also resets an auto-reset event, the same end state ResetEvent leaves
def(NT, both('ResetEvent'), 2, async (c) => {
	const [h, pPrev] = [c.arg(0), c.arg(1)];
	if (fromBridgeHandle(h) !== null) {
		const r = await viaBridge(c, 'NtResetEvent', [h, pPrev]);
		if (r !== null) return c.ret(r);
	}
	const w = await c.callHle('kernel32.dll', 'WaitForSingleObject', [h, 0]);
	if (w === 0xffff_ffff) return c.ret(STATUS_INVALID_HANDLE);
	const ok = await c.callHle('kernel32.dll', 'ResetEvent', [h]);
	if (!ok) return c.ret(STATUS_INVALID_HANDLE);
	if (pPrev !== 0) c.mem.writeU32(pPrev, w === 0 ? 1 : 0);
	c.ret(STATUS_SUCCESS);
});
def(NT, 'RtlGetLastNtStatus', 0, (c) => c.ret(c.mem.readU32(TEB_ADDR + 0xbf4)));

// ---------------------------------------------------------------------------
// files: kernel32 handles map onto NtKernel handles through fileHandles

interface NtFileBody {
	posixPath: string;
	winPath: string;
	isDirectory: boolean;
	position: number;
}
interface FileRef {
	nt: number;
	body: NtFileBody;
	setPosition(n: number): void;
	retarget(posix: string): void;
}

const fileRef = (c: CoverageCall, h: number): FileRef | null => {
	const om = c.host.kernel.objectManager;
	const k32 = c.host.fileHandles.get(h);
	const nt = k32 ? k32.ntHandle : h;
	const e = om.handles.get<NtFileBody>(nt);
	if (!e || (e.type !== 'File' && e.type !== 'Directory') || typeof e.object.posixPath !== 'string') return null;
	const body = e.object;
	return {
		nt,
		body,
		setPosition(n: number): void {
			body.position = n;
			if (k32) k32.position = n;
		},
		retarget(posix: string): void {
			body.posixPath = posix;
			body.winPath = om.posixToWindows(posix);
			if (k32) k32.posixPath = posix;
		},
	};
};

const statOf = async (
	c: CoverageCall,
	posix: string
): Promise<{ isDirectory: boolean; size: number; mtimeMs: number } | null> => {
	try {
		return await c.host.kernel.fs.stat(posix);
	} catch {
		return null;
	}
};

const resizeFile = async (c: CoverageCall, posix: string, size: number): Promise<void> => {
	const fs = c.host.kernel.fs;
	const old = (await fs.exists(posix)) ? await fs.readFileBytes(posix) : new Uint8Array(0);
	if (old.length === size) return;
	const next = new Uint8Array(size);
	next.set(old.subarray(0, Math.min(old.length, size)));
	await fs.writeFileBytes(posix, next);
};

// NtSetInformationFile(FileHandle, IoStatusBlock, FileInformation, Length, FileInformationClass)
def(NT, both('SetInformationFile'), 5, async (c) => {
	const [h, iosb, info, len, cls] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const f = fileRef(c, h);
	const done = (status: number, n = 0): void => {
		writeIosb(c, iosb, status, n);
		c.ret(status);
	};
	if (!f) return done(STATUS_INVALID_HANDLE);
	const fs = c.host.kernel.fs;
	const need = (n: number): boolean => len >= n && info !== 0;
	switch (cls) {
		case 4: // FileBasicInformation: the VFS keeps no settable times or attributes
			return need(40) ? done(STATUS_SUCCESS) : done(STATUS_INFO_LENGTH_MISMATCH);
		case 10: // FileRenameInformation { BOOLEAN ReplaceIfExists; HANDLE RootDirectory; ULONG FileNameLength; WCHAR FileName[]; }
		case 65: {
			// FileRenameInformationEx: ULONG Flags instead of the BOOLEAN (FILE_RENAME_REPLACE_IF_EXISTS 1)
			if (!need(12)) return done(STATUS_INFO_LENGTH_MISMATCH);
			const replace = cls === 10 ? c.mem.readU8(info) !== 0 : (c.mem.readU32(info) & 1) !== 0;
			const root = c.mem.readU32(info + 4);
			const nameLen = c.mem.readU32(info + 8) >>> 1;
			let name = '';
			for (let i = 0; i < nameLen; i++) name += String.fromCharCode(c.mem.readU16(info + 12 + i * 2));
			let target: string;
			if (root !== 0) {
				const dir = fileRef(c, root);
				if (!dir) return done(STATUS_INVALID_HANDLE);
				target = `${dir.body.posixPath.replace(/\/$/, '')}/${name.replace(/\\/g, '/')}`;
			} else if (!/[\\/]/.test(name)) {
				// a bare name renames within the same directory
				target = `${f.body.posixPath.slice(0, f.body.posixPath.lastIndexOf('/'))}/${name}`;
			} else {
				target = c.host.kernel.objectManager.windowsToPosix(name.replace(/^\\\?\?\\/, ''));
			}
			if (target === f.body.posixPath) return done(STATUS_SUCCESS);
			if ((await fs.exists(target)) && !replace) return done(STATUS_OBJECT_NAME_COLLISION);
			try {
				if (await fs.exists(target)) await fs.rm(target, { recursive: false });
				await fs.rename(f.body.posixPath, target);
			} catch {
				return done(STATUS_ACCESS_DENIED);
			}
			f.retarget(target);
			return done(STATUS_SUCCESS);
		}
		case 13: // FileDispositionInformation { BOOLEAN DeleteFile; }
		case 64: {
			// FileDispositionInformationEx { ULONG Flags; } FILE_DISPOSITION_DELETE 1.
			// The VFS has no delete-on-close, so the file goes now: callers set this and close next.
			if (!need(cls === 13 ? 1 : 4)) return done(STATUS_INFO_LENGTH_MISMATCH);
			const del = cls === 13 ? c.mem.readU8(info) !== 0 : (c.mem.readU32(info) & 1) !== 0;
			if (!del) return done(STATUS_SUCCESS);
			const st = await statOf(c, f.body.posixPath);
			if (!st) return done(STATUS_OBJECT_NAME_NOT_FOUND);
			if (st.isDirectory && (await fs.readdir(f.body.posixPath)).length > 0)
				return done(STATUS_DIRECTORY_NOT_EMPTY);
			await fs.rm(f.body.posixPath, { recursive: false });
			return done(STATUS_SUCCESS);
		}
		case 14: // FilePositionInformation
			if (!need(8)) return done(STATUS_INFO_LENGTH_MISMATCH);
			f.setPosition(Number(c.mem.readU64(info)));
			return done(STATUS_SUCCESS);
		case 19: // FileAllocationInformation: shrinking below the end of file truncates
		case 20: {
			// FileEndOfFileInformation
			if (!need(8)) return done(STATUS_INFO_LENGTH_MISMATCH);
			if (f.body.isDirectory) return done(STATUS_INVALID_PARAMETER);
			const size = Number(c.mem.readU64(info));
			const st = await statOf(c, f.body.posixPath);
			if (cls === 20 || (st && size < st.size)) await resizeFile(c, f.body.posixPath, size);
			return done(STATUS_SUCCESS);
		}
		case 11: // FileLinkInformation: the VFS has no hard links
			return done(STATUS_NOT_SUPPORTED);
		case 16: // FileModeInformation
		case 39: // FileValidDataLengthInformation
			return need(4) ? done(STATUS_SUCCESS) : done(STATUS_INFO_LENGTH_MISMATCH);
		default:
			return done(STATUS_INVALID_INFO_CLASS);
	}
});

// the volume kernel32 GetVolumeInformation and GetDiskFreeSpaceEx describe: NTFS, 40 GiB, 32 GiB free
const VOLUME_LABEL = 'VIBEOS';
const VOLUME_SERIAL = 0x2026_1210;
const CLUSTER_SECTORS = 8;
const TOTAL_CLUSTERS = (40n * 1024n * 1024n * 1024n) / 4096n;
const FREE_CLUSTERS = (32n * 1024n * 1024n * 1024n) / 4096n;

def(NT, both('QueryVolumeInformationFile'), 5, (c) => {
	const [h, iosb, buf, len, cls] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const done = (status: number, n = 0): void => {
		writeIosb(c, iosb, status, n);
		c.ret(status);
	};
	if (!fileRef(c, h)) return done(STATUS_INVALID_HANDLE);
	const fixed = (n: number, fill: (p: number) => void): void => {
		if (len < n || buf === 0) return done(STATUS_INFO_LENGTH_MISMATCH);
		fill(buf);
		done(STATUS_SUCCESS, n);
	};
	// a fixed part followed by a name; a short buffer keeps what fits and says so
	const named = (head: number, name: string, fill: (p: number) => void): void => {
		if (len < head || buf === 0) return done(STATUS_INFO_LENGTH_MISMATCH);
		fill(buf);
		const room = Math.min(name.length, (len - head) >> 1);
		writeWide(c, buf + head, name.slice(0, room));
		done(room < name.length ? STATUS_BUFFER_OVERFLOW : STATUS_SUCCESS, head + room * 2);
	};
	switch (cls) {
		case 1: // FileFsVolumeInformation
			return named(18, VOLUME_LABEL, (p) => {
				c.mem.writeU64(p, msToFileTime(Date.UTC(2026, 0, 1)));
				c.mem.writeU32(p + 8, VOLUME_SERIAL);
				c.mem.writeU32(p + 12, VOLUME_LABEL.length * 2);
				c.mem.writeU8(p + 16, 1);
				c.mem.writeU8(p + 17, 0);
			});
		case 3: // FileFsSizeInformation
			return fixed(24, (p) => {
				c.mem.writeU64(p, TOTAL_CLUSTERS);
				c.mem.writeU64(p + 8, FREE_CLUSTERS);
				c.mem.writeU32(p + 16, CLUSTER_SECTORS);
				c.mem.writeU32(p + 20, 512);
			});
		case 4: // FileFsDeviceInformation: FILE_DEVICE_DISK, FILE_DEVICE_IS_MOUNTED
			return fixed(8, (p) => {
				c.mem.writeU32(p, 7);
				c.mem.writeU32(p + 4, 0x20);
			});
		case 5: // FileFsAttributeInformation: CASE_PRESERVED | UNICODE_ON_DISK | CASE_SENSITIVE_SEARCH
			return named(12, 'NTFS', (p) => {
				c.mem.writeU32(p, 7);
				c.mem.writeU32(p + 4, 255);
				c.mem.writeU32(p + 8, 8);
			});
		case 7: // FileFsFullSizeInformation
			return fixed(32, (p) => {
				c.mem.writeU64(p, TOTAL_CLUSTERS);
				c.mem.writeU64(p + 8, FREE_CLUSTERS);
				c.mem.writeU64(p + 16, FREE_CLUSTERS);
				c.mem.writeU32(p + 24, CLUSTER_SECTORS);
				c.mem.writeU32(p + 28, 512);
			});
		case 11: // FileFsSectorSizeInformation
			return fixed(28, (p) => {
				for (let i = 0; i < 4; i++) c.mem.writeU32(p + i * 4, 512);
				c.mem.writeU32(p + 16, 3); // SSINFO_FLAGS_ALIGNED_DEVICE | SSINFO_FLAGS_PARTITION_ALIGNED_ON_DEVICE
				c.mem.writeU32(p + 20, 0);
				c.mem.writeU32(p + 24, 0);
			});
		default:
			return done(STATUS_INVALID_INFO_CLASS);
	}
});

// DOS wildcard match as FsRtlIsNameInExpression does it for * and ?
const wildMatch = (name: string, mask: string): boolean => {
	if (mask === '' || mask === '*' || mask === '*.*') return true;
	const re = new RegExp(
		`^${mask
			.replace(/[.+^${}()|[\]\\]/g, (m) => `\\${m}`)
			.replace(/\*/g, '.*')
			.replace(/\?/g, '.')}$`,
		'i'
	);
	return re.test(name);
};

// NtQueryDirectoryFile(FileHandle, Event, ApcRoutine, ApcContext, IoStatusBlock, FileInformation,
//   Length, FileInformationClass, ReturnSingleEntry, FileName, RestartScan)
def(NT, both('QueryDirectoryFile'), 11, async (c) => {
	const a = Array.from({ length: 11 }, (_, i) => c.arg(i));
	const [h, , , , iosb, buf, len, cls] = a;
	const single = (a[8] & 0xff) !== 0;
	const pMask = a[9];
	const restart = (a[10] & 0xff) !== 0;
	const done = (status: number, n = 0): void => {
		writeIosb(c, iosb, status, n);
		c.ret(status);
	};
	const f = fileRef(c, h);
	if (!f) return done(STATUS_INVALID_HANDLE);
	if (!f.body.isDirectory) return done(STATUS_INVALID_PARAMETER);
	// fixed size and FileName offset per class; FileNameLength sits at +60 except for names (+8)
	const layouts: Record<number, number> = { 1: 64, 2: 68, 3: 94, 12: 12, 37: 104, 38: 80 };
	const head = layouts[cls];
	if (head === undefined) return done(STATUS_INVALID_INFO_CLASS);
	const st = stateOf(c);
	let cur = st.dirCursors.get(f.nt);
	const first = !cur || restart;
	if (first) {
		const mask = pMask !== 0 ? readUnicodeString(c, pMask) : (cur?.mask ?? '*');
		let names: string[];
		try {
			names = await c.host.kernel.fs.readdir(f.body.posixPath);
		} catch {
			return done(STATUS_INVALID_HANDLE);
		}
		names.sort((x, y) => (x.toUpperCase() < y.toUpperCase() ? -1 : x.toUpperCase() > y.toUpperCase() ? 1 : 0));
		const isRoot = /^[A-Za-z]:\\?$/.test(f.body.winPath);
		const all = isRoot ? names : ['.', '..', ...names];
		cur = { names: all.filter((n) => wildMatch(n, mask)), index: 0, mask };
		st.dirCursors.set(f.nt, cur);
	}
	const list = cur!.names ?? [];
	if (cur!.index >= list.length) return done(first ? STATUS_NO_SUCH_FILE : STATUS_NO_MORE_FILES);
	let pos = 0;
	let prev = -1;
	let wrote = 0;
	while (cur!.index < list.length) {
		const name = list[cur!.index];
		const childPosix =
			name === '.'
				? f.body.posixPath
				: name === '..'
					? f.body.posixPath.replace(/\/[^/]+$/, '') || '/'
					: `${f.body.posixPath.replace(/\/$/, '')}/${name}`;
		const s = await statOf(c, childPosix);
		const size = s && !s.isDirectory ? s.size : 0;
		const entryLen = head + name.length * 2;
		const aligned = (pos + 7) & ~7;
		if (aligned + entryLen > len) {
			if (wrote === 0) {
				if (len < head) return done(STATUS_INFO_LENGTH_MISMATCH);
				return done(STATUS_BUFFER_OVERFLOW, 0);
			}
			break;
		}
		const p = buf + aligned;
		if (prev >= 0) c.mem.writeU32(buf + prev, aligned - prev);
		c.mem.zero(p, head);
		c.mem.writeU32(p + 4, cur!.index);
		if (cls === 12) {
			c.mem.writeU32(p + 8, name.length * 2);
		} else {
			const ft = msToFileTime(s ? s.mtimeMs : Date.now());
			for (let i = 0; i < 4; i++) c.mem.writeU64(p + 8 + i * 8, ft);
			c.mem.writeU64(p + 40, BigInt(size));
			c.mem.writeU64(p + 48, BigInt((size + 4095) & ~4095));
			c.mem.writeU32(p + 56, s?.isDirectory ? 0x10 : 0x20);
			c.mem.writeU32(p + 60, name.length * 2);
			if (cls === 3 || cls === 37) {
				const short = name === '.' || name === '..' ? '' : shortNameOf(name);
				if (short && short !== name) {
					c.mem.writeU8(p + 68, short.length * 2);
					writeWide(c, p + 70, short.slice(0, 12));
				}
			}
			if (cls === 37) c.mem.writeU64(p + 96, BigInt(cur!.index + 1));
			if (cls === 38) c.mem.writeU64(p + 72, BigInt(cur!.index + 1));
		}
		writeWide(c, p + head, name);
		prev = aligned;
		pos = aligned + entryLen;
		wrote++;
		cur!.index++;
		if (single) break;
	}
	done(STATUS_SUCCESS, pos);
});

// NtFsControlFile(FileHandle, Event, Apc, ApcContext, IoStatusBlock, FsControlCode, In, InLen, Out, OutLen)
def(NT, both('FsControlFile'), 10, (c) => {
	const [h, , , , iosb, code, , , out, outLen] = Array.from({ length: 10 }, (_, i) => c.arg(i));
	const done = (status: number, n = 0): void => {
		writeIosb(c, iosb, status, n);
		c.ret(status);
	};
	if (!fileRef(c, h)) return done(STATUS_INVALID_HANDLE);
	switch (code) {
		case 0x0009_0028: // FSCTL_IS_VOLUME_MOUNTED
		case 0x0009_00c4: // FSCTL_SET_SPARSE
		case 0x0009_c040: // FSCTL_SET_COMPRESSION
			return done(STATUS_SUCCESS);
		case 0x0009_003c: // FSCTL_GET_COMPRESSION: COMPRESSION_FORMAT_NONE
			if (out === 0 || outLen < 2) return done(STATUS_BUFFER_TOO_SMALL);
			c.mem.writeU16(out, 0);
			return done(STATUS_SUCCESS, 2);
		case 0x0009_00a8: // FSCTL_GET_REPARSE_POINT
			return done(0xc000_0275); // STATUS_NOT_A_REPARSE_POINT
		case 0x0009_009c: // FSCTL_GET_OBJECT_ID
			return done(STATUS_OBJECT_NAME_NOT_FOUND);
		default:
			return done(STATUS_INVALID_DEVICE_REQUEST);
	}
});
// NtDeviceIoControlFile: the disk geometry and size queries the C: volume answers
def(NT, both('DeviceIoControlFile'), 10, (c) => {
	const [h, , , , iosb, code, , , out, outLen] = Array.from({ length: 10 }, (_, i) => c.arg(i));
	const done = (status: number, n = 0): void => {
		writeIosb(c, iosb, status, n);
		c.ret(status);
	};
	if (!fileRef(c, h)) return done(STATUS_INVALID_HANDLE);
	const bytes = TOTAL_CLUSTERS * 4096n;
	const put = (n: number, fill: (p: number) => void): void => {
		if (out === 0 || outLen < n) return done(STATUS_BUFFER_TOO_SMALL);
		fill(out);
		done(STATUS_SUCCESS, n);
	};
	switch (code) {
		case 0x0007_0000: // IOCTL_DISK_GET_DRIVE_GEOMETRY
			return put(24, (p) => {
				c.mem.writeU64(p, bytes / (255n * 63n * 512n));
				c.mem.writeU32(p + 8, 12); // FixedMedia
				c.mem.writeU32(p + 12, 255);
				c.mem.writeU32(p + 16, 63);
				c.mem.writeU32(p + 20, 512);
			});
		case 0x0007_405c: // IOCTL_DISK_GET_LENGTH_INFO
			return put(8, (p) => c.mem.writeU64(p, bytes));
		case 0x002d_1080: // IOCTL_STORAGE_GET_DEVICE_NUMBER
			return put(12, (p) => {
				c.mem.writeU32(p, 7);
				c.mem.writeU32(p + 4, 0);
				c.mem.writeU32(p + 8, 1);
			});
		default:
			return done(STATUS_INVALID_DEVICE_REQUEST);
	}
});
// I/O completes synchronously, so there is never a pending request to cancel
def(NT, both('CancelSynchronousIoFile'), 3, (c) => {
	writeIosb(c, c.arg(2), STATUS_NOT_FOUND, 0);
	c.ret(c.arg(0) === 0 ? STATUS_INVALID_HANDLE : STATUS_NOT_FOUND);
});
def(NT, both('QueryEaFile'), 9, (c) => {
	const ok = fileRef(c, c.arg(0)) !== null;
	writeIosb(c, c.arg(1), ok ? STATUS_NO_EAS_ON_FILE : STATUS_INVALID_HANDLE, 0);
	c.ret(ok ? STATUS_NO_EAS_ON_FILE : STATUS_INVALID_HANDLE);
});
def(NT, both('SetEaFile'), 4, (c) => {
	const ok = fileRef(c, c.arg(0)) !== null;
	writeIosb(c, c.arg(1), ok ? STATUS_EAS_NOT_SUPPORTED : STATUS_INVALID_HANDLE, 0);
	c.ret(ok ? STATUS_EAS_NOT_SUPPORTED : STATUS_INVALID_HANDLE);
});

// ---------------------------------------------------------------------------
// registry keys: NtKernel key handles, advapi32 handles and the predefined roots

const ROOT_KEYS: Record<number, string> = {
	0x8000_0000: 'HKCR',
	0x8000_0001: 'HKCU',
	0x8000_0002: 'HKLM',
	0x8000_0003: 'HKU',
	0x8000_0005: 'HKLM\\System\\CurrentControlSet\\Hardware Profiles\\Current',
};
const keyPathOf = (c: CoverageCall, h: number): string | null => {
	const u = h >>> 0;
	if (ROOT_KEYS[u]) return ROOT_KEYS[u];
	const e = c.host.kernel.objectManager.handles.get<{ keyPath: string }>(u, 'Key');
	if (e) return e.object.keyPath;
	const reg = (c.host as unknown as { regHandles?: Map<number, { keyPath: string }> }).regHandles;
	return reg?.get(u)?.keyPath ?? null;
};
// HKLM\X -> \REGISTRY\MACHINE\X, the name the kernel reports for a key
export function keyNtName(path: string): string {
	const [hive, ...rest] = path.split('\\');
	const tail = rest.length ? `\\${rest.join('\\')}` : '';
	switch (hive.toUpperCase()) {
		case 'HKLM':
			return `\\REGISTRY\\MACHINE${tail}`;
		case 'HKU':
			return `\\REGISTRY\\USER${tail}`;
		case 'HKCU':
			return `\\REGISTRY\\USER\\${USER_SID}${tail}`;
		case 'HKCR':
			return `\\REGISTRY\\MACHINE\\SOFTWARE\\Classes${tail}`;
		default:
			return path;
	}
}
// \Registry\Machine\X -> HKLM\X
const ntKeyToPath = (nt: string): string => {
	const m = /^\\registry\\(machine|user)(\\.*)?$/i.exec(nt);
	if (!m) return nt;
	const rest = m[2] ?? '';
	if (m[1].toLowerCase() === 'machine') return `HKLM${rest}`;
	const userPrefix = `\\${USER_SID}`;
	if (rest.toLowerCase().startsWith(userPrefix.toLowerCase())) return `HKCU${rest.slice(userPrefix.length)}`;
	return `HKU${rest}`;
};

export function regValueBytes(v: RegValue): Uint8Array {
	const wide = (s: string): Uint8Array => {
		const b = new Uint8Array(s.length * 2);
		for (let i = 0; i < s.length; i++) {
			b[i * 2] = s.charCodeAt(i) & 0xff;
			b[i * 2 + 1] = s.charCodeAt(i) >> 8;
		}
		return b;
	};
	switch (v.type) {
		case RegValueType.REG_SZ:
		case RegValueType.REG_EXPAND_SZ:
			return wide(`${v.data}\0`);
		case RegValueType.REG_MULTI_SZ:
			return wide(`${v.data.join('\0')}\0\0`);
		case RegValueType.REG_DWORD: {
			const b = new Uint8Array(4);
			new DataView(b.buffer).setUint32(0, v.data >>> 0, true);
			return b;
		}
		case RegValueType.REG_QWORD: {
			const b = new Uint8Array(8);
			new DataView(b.buffer).setBigUint64(0, BigInt.asUintN(64, v.data), true);
			return b;
		}
		default:
			return v.data;
	}
}

// NtQueryKey(KeyHandle, KeyInformationClass, KeyInformation, Length, ResultLength)
def(NT, both('QueryKey'), 5, (c) => {
	const [h, cls, buf, len, pRet] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const path = keyPathOf(c, h);
	const reg = c.host.kernel.registry;
	if (path === null) return c.ret(STATUS_INVALID_HANDLE);
	if (!reg.hasKey(path) && !ROOT_KEYS[h >>> 0]) return c.ret(0xc000_017c); // STATUS_KEY_DELETED
	const subs = reg.enumSubKeys(path) ?? [];
	const vals = reg.enumValues(path) ?? [];
	const leaf = path.slice(path.lastIndexOf('\\') + 1);
	const now = msToFileTime(Date.now());
	const maxName = subs.reduce((m, s) => Math.max(m, s.length * 2), 0);
	const maxValName = vals.reduce((m, v) => Math.max(m, v.name.length * 2), 0);
	const maxData = vals.reduce((m, v) => Math.max(m, regValueBytes(v.value).length), 0);
	// fixed part, then a name; too short for the fixed part is BUFFER_TOO_SMALL, a cut name BUFFER_OVERFLOW
	const named = (head: number, name: string, fill: (p: number) => void): void => {
		const need = head + name.length * 2;
		if (pRet !== 0) c.mem.writeU32(pRet, need);
		if (len < head || buf === 0) return c.ret(STATUS_BUFFER_TOO_SMALL);
		c.mem.zero(buf, head);
		fill(buf);
		const room = Math.min(name.length, (len - head) >> 1);
		writeWide(c, buf + head, name.slice(0, room));
		c.ret(room < name.length ? STATUS_BUFFER_OVERFLOW : STATUS_SUCCESS);
	};
	switch (cls) {
		case 0: // KeyBasicInformation
			return named(16, leaf, (p) => {
				c.mem.writeU64(p, now);
				c.mem.writeU32(p + 12, leaf.length * 2);
			});
		case 1: // KeyNodeInformation: no class names are stored
			return named(24, leaf, (p) => {
				c.mem.writeU64(p, now);
				c.mem.writeU32(p + 12, 0xffff_ffff);
				c.mem.writeU32(p + 20, leaf.length * 2);
			});
		case 2: // KeyFullInformation
			return named(44, '', (p) => {
				c.mem.writeU64(p, now);
				c.mem.writeU32(p + 12, 0xffff_ffff);
				c.mem.writeU32(p + 20, subs.length);
				c.mem.writeU32(p + 24, maxName);
				c.mem.writeU32(p + 32, vals.length);
				c.mem.writeU32(p + 36, maxValName);
				c.mem.writeU32(p + 40, maxData);
			});
		case 3: {
			// KeyNameInformation: the full kernel name
			const full = keyNtName(path);
			return named(4, full, (p) => c.mem.writeU32(p, full.length * 2));
		}
		case 4: // KeyCachedInformation
			return named(36, '', (p) => {
				c.mem.writeU64(p, now);
				c.mem.writeU32(p + 12, subs.length);
				c.mem.writeU32(p + 16, maxName);
				c.mem.writeU32(p + 20, vals.length);
				c.mem.writeU32(p + 24, maxValName);
				c.mem.writeU32(p + 28, maxData);
				c.mem.writeU32(p + 32, leaf.length * 2);
			});
		case 7: // KeyHandleTagsInformation
			return named(4, '', (p) => c.mem.writeU32(p, 0));
		default:
			return c.ret(STATUS_INVALID_PARAMETER);
	}
});
def(NT, both('DeleteValueKey'), 2, async (c) => {
	const path = keyPathOf(c, c.arg(0));
	if (path === null) return c.ret(STATUS_INVALID_HANDLE);
	const reg = c.host.kernel.registry;
	if (!reg.deleteValue(path, readUnicodeString(c, c.arg(1)))) return c.ret(STATUS_OBJECT_NAME_NOT_FOUND);
	await reg.save(c.host.kernel.fs);
	c.ret(STATUS_SUCCESS);
});
def(NT, both('DeleteKey'), 1, async (c) => {
	const h = c.arg(0) >>> 0;
	const path = keyPathOf(c, h);
	if (path === null) return c.ret(STATUS_INVALID_HANDLE);
	if (ROOT_KEYS[h] || !path.includes('\\')) return c.ret(STATUS_CANNOT_DELETE);
	const reg = c.host.kernel.registry;
	if (!reg.deleteKey(path)) return c.ret(0xc000_017c); // STATUS_KEY_DELETED
	await reg.save(c.host.kernel.fs);
	c.ret(STATUS_SUCCESS);
});
// hive load and unload need the restore privilege enabled, and the VFS holds no hive files
// the registry can mount, so with the privilege on the answer is that the hive is not there
def(NT, both('LoadKey'), 2, (c) =>
	c.ret(stateOf(c).enabledPrivileges.has(18) ? STATUS_OBJECT_NAME_NOT_FOUND : STATUS_PRIVILEGE_NOT_HELD)
);
def(NT, both('UnloadKey'), 1, (c) =>
	c.ret(stateOf(c).enabledPrivileges.has(18) ? STATUS_INVALID_PARAMETER : STATUS_PRIVILEGE_NOT_HELD)
);
def(NT, 'RtlOpenCurrentUser', 2, (c) => {
	const ph = c.arg(1);
	if (ph === 0) return c.ret(STATUS_INVALID_PARAMETER);
	const r = c.host.kernel.NtOpenKey('HKCU');
	if (r.status !== STATUS_SUCCESS) return c.ret(r.status);
	c.mem.writeU32(ph, r.handle);
	c.ret(STATUS_SUCCESS);
});
def(NT, 'RtlFormatCurrentUserKeyPath', 1, (c) => {
	if (c.arg(0) === 0) return c.ret(STATUS_INVALID_PARAMETER);
	allocUnicodeString(c, c.arg(0), `\\REGISTRY\\USER\\${USER_SID}`);
	c.ret(STATUS_SUCCESS);
});

// RTL_REGISTRY_* relative roots
const rtlRegistryBase = (c: CoverageCall, relativeTo: number, pPath: number): string | null => {
	const rel = relativeTo & 0x3fff_ffff;
	if (relativeTo & 0x4000_0000) return keyPathOf(c, pPath); // RTL_REGISTRY_HANDLE
	const path = pPath !== 0 ? c.mem.readWString(pPath, 1024) : '';
	const join = (base: string): string => (path ? `${base}\\${path.replace(/^\\+/, '')}` : base);
	switch (rel) {
		case 0:
			return ntKeyToPath(path);
		case 1:
			return join('HKLM\\System\\CurrentControlSet\\Services');
		case 2:
			return join('HKLM\\System\\CurrentControlSet\\Control');
		case 3:
			return join('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion');
		case 4:
			return join('HKLM\\Hardware\\DeviceMap');
		case 5:
			return join('HKCU');
		default:
			return null;
	}
};
def(NT, 'RtlCheckRegistryKey', 2, (c) => {
	const path = rtlRegistryBase(c, c.arg(0), c.arg(1));
	if (path === null) return c.ret(STATUS_INVALID_PARAMETER);
	c.ret(c.host.kernel.registry.hasKey(path) ? STATUS_SUCCESS : STATUS_OBJECT_NAME_NOT_FOUND);
});

// RTL_QUERY_REGISTRY_TABLE (28 bytes): QueryRoutine, Flags, Name, EntryContext, DefaultType, DefaultData, DefaultLength
const RQ_SUBKEY = 0x01;
const RQ_TOPKEY = 0x02;
const RQ_REQUIRED = 0x04;
const RQ_NOVALUE = 0x08;
const RQ_NOEXPAND = 0x10;
const RQ_DIRECT = 0x20;
const RQ_DELETE = 0x40;

const expandWith = (lookup: (name: string) => string | undefined, src: string): string =>
	src.replace(/%([^%]+)%/g, (m, name: string) => lookup(name) ?? m);

def(NT, ['RtlQueryRegistryValues', 'RtlQueryRegistryValuesEx'], 5, async (c) => {
	const [relativeTo, pPath, table, context] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const reg = c.host.kernel.registry;
	const base = rtlRegistryBase(c, relativeTo, pPath);
	if (base === null) return c.ret(STATUS_INVALID_PARAMETER);
	if (!reg.hasKey(base)) return c.ret(relativeTo & 0x8000_0000 ? STATUS_SUCCESS : STATUS_OBJECT_NAME_NOT_FOUND);
	const env = (name: string): string | undefined => c.host.env.get(name.toUpperCase());
	let key = base;
	const deliver = async (
		routine: number,
		flags: number,
		name: string,
		type: number,
		data: Uint8Array,
		entryCtx: number
	): Promise<number> => {
		if (flags & RQ_DIRECT) {
			if (
				type === RegValueType.REG_SZ ||
				type === RegValueType.REG_EXPAND_SZ ||
				type === RegValueType.REG_MULTI_SZ
			) {
				const bytes = data.length;
				let ubuf = c.mem.readU32(entryCtx + 4);
				if (ubuf === 0) {
					ubuf = c.mem.heapAlloc(Math.max(2, bytes), true);
					c.mem.writeU32(entryCtx + 4, ubuf);
					c.mem.writeU16(entryCtx + 2, Math.min(bytes, 0xffff));
				} else if (c.mem.readU16(entryCtx + 2) < bytes) return STATUS_BUFFER_TOO_SMALL;
				c.mem.writeBytes(ubuf, data);
				c.mem.writeU16(entryCtx, Math.max(0, bytes - 2));
				return STATUS_SUCCESS;
			}
			if (data.length <= 4) {
				c.mem.zero(entryCtx, 4);
				c.mem.writeBytes(entryCtx, data);
				return STATUS_SUCCESS;
			}
			// larger data: a signed LONG gives the buffer size; negative stores the data alone
			const sz = c.mem.readI32(entryCtx);
			if (sz < 0) {
				if (-sz < data.length) return STATUS_BUFFER_TOO_SMALL;
				c.mem.writeBytes(entryCtx, data);
			} else {
				if (sz < data.length + 8) return STATUS_BUFFER_TOO_SMALL;
				c.mem.writeU32(entryCtx, data.length);
				c.mem.writeU32(entryCtx + 4, type);
				c.mem.writeBytes(entryCtx + 8, data);
			}
			return STATUS_SUCCESS;
		}
		if (routine === 0) return STATUS_SUCCESS;
		const pName = c.allocStr(name, true);
		const pData = c.mem.heapAlloc(Math.max(4, data.length), true);
		c.mem.writeBytes(pData, data);
		try {
			return await c.callGuest(routine, [pName, type, data.length ? pData : 0, data.length, context, entryCtx]);
		} finally {
			c.mem.heapFree(pName);
			c.mem.heapFree(pData);
		}
	};
	const deliverValue = async (
		routine: number,
		flags: number,
		name: string,
		v: RegValue,
		entryCtx: number
	): Promise<number> => {
		if (v.type === RegValueType.REG_EXPAND_SZ && !(flags & RQ_NOEXPAND)) {
			const s = expandWith(env, v.data);
			return deliver(
				routine,
				flags,
				name,
				RegValueType.REG_SZ,
				regValueBytes({ type: RegValueType.REG_SZ, data: s }),
				entryCtx
			);
		}
		if (v.type === RegValueType.REG_MULTI_SZ && !(flags & (RQ_NOEXPAND | RQ_DIRECT))) {
			for (const s of v.data) {
				const r = await deliver(
					routine,
					flags,
					name,
					RegValueType.REG_SZ,
					regValueBytes({ type: RegValueType.REG_SZ, data: s }),
					entryCtx
				);
				if (r >>> 0 >= 0x8000_0000) return r;
			}
			return STATUS_SUCCESS;
		}
		return deliver(routine, flags, name, v.type, regValueBytes(v), entryCtx);
	};
	for (let e = table; ; e += 28) {
		const [routine, flags, pName, entryCtx, defType, defData, defLen] = [0, 4, 8, 12, 16, 20, 24].map((o) =>
			c.mem.readU32(e + o)
		);
		if (routine === 0 && pName === 0) break;
		const name = pName !== 0 ? c.mem.readWString(pName, 512) : '';
		if (flags & (RQ_SUBKEY | RQ_TOPKEY)) {
			if (flags & RQ_TOPKEY) key = base;
			if (flags & RQ_SUBKEY) key = `${base}\\${name}`;
			if (!reg.hasKey(key) && flags & RQ_REQUIRED) return c.ret(STATUS_OBJECT_NAME_NOT_FOUND);
			if (routine === 0) continue;
		}
		if (flags & RQ_NOVALUE) {
			const r = await deliver(
				routine,
				flags & ~RQ_DIRECT,
				name,
				RegValueType.REG_NONE,
				new Uint8Array(0),
				entryCtx
			);
			if (r >>> 0 >= 0x8000_0000) return c.ret(r);
			continue;
		}
		if (pName === 0 || flags & RQ_SUBKEY) {
			for (const v of reg.enumValues(key) ?? []) {
				const r = await deliverValue(routine, flags & ~RQ_DIRECT, v.name, v.value, entryCtx);
				if (r >>> 0 >= 0x8000_0000) return c.ret(r);
			}
			continue;
		}
		const v = reg.queryValue(key, name);
		let r = STATUS_SUCCESS;
		if (v) {
			r = await deliverValue(routine, flags, name, v, entryCtx);
			if (flags & RQ_DELETE) reg.deleteValue(key, name);
		} else if (flags & RQ_REQUIRED) {
			return c.ret(STATUS_OBJECT_NAME_NOT_FOUND);
		} else if (defType !== RegValueType.REG_NONE && defData !== 0) {
			let data: Uint8Array;
			if (defLen === 0 && (defType === RegValueType.REG_SZ || defType === RegValueType.REG_EXPAND_SZ)) {
				data = regValueBytes({ type: RegValueType.REG_SZ, data: c.mem.readWString(defData, 4096) });
			} else data = c.mem.readBytes(defData, defLen).slice();
			r = await deliver(routine, flags, name, defType, data, entryCtx);
		}
		if (r >>> 0 >= 0x8000_0000) return c.ret(r);
	}
	c.ret(STATUS_SUCCESS);
});

// ---------------------------------------------------------------------------
// object queries over the handle kinds this process can hold

interface HandleInfo {
	type: string;
	name: string;
	access: number;
}
const handleInfo = (c: CoverageCall, h: number): HandleInfo | null => {
	const u = h >>> 0;
	if (u === CURRENT_PROCESS) return { type: 'Process', name: '', access: 0x1f_ffff };
	if (u === CURRENT_THREAD) return { type: 'Thread', name: '', access: 0x1f_ffff };
	if (c.host.openProcessHandles.has(u)) return { type: 'Process', name: '', access: 0x1f_ffff };
	const k32 = c.host.fileHandles.get(u);
	const om = c.host.kernel.objectManager;
	const e = om.handles.get<Record<string, unknown>>(k32 ? k32.ntHandle : u);
	if (e) {
		const o = e.object;
		if ((e.type === 'File' || e.type === 'Directory') && typeof o.winPath === 'string') {
			return { type: 'File', name: ntDevicePath(o.winPath), access: e.accessMask };
		}
		if (e.type === 'Key' && typeof o.keyPath === 'string')
			return { type: 'Key', name: keyNtName(o.keyPath), access: e.accessMask };
		const full = typeof o.fullPath === 'string' ? o.fullPath : typeof o.name === 'string' ? o.name : '';
		return { type: e.type, name: full, access: e.accessMask };
	}
	const reg = (c.host as unknown as { regHandles?: Map<number, { keyPath: string }> }).regHandles?.get(u);
	if (reg) return { type: 'Key', name: keyNtName(reg.keyPath), access: 0xf003f };
	return null;
};

// NtQueryObject(Handle, ObjectInformationClass, ObjectInformation, Length, ReturnLength)
def(NT, both('QueryObject'), 5, (c) => {
	const [h, cls, buf, len, pRet] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const info = handleInfo(c, h);
	if (!info) return c.ret(STATUS_INVALID_HANDLE);
	const unicodeAt = (p: number, text: string, at: number): void => {
		c.mem.writeU16(p, text.length * 2);
		c.mem.writeU16(p + 2, text ? (text.length + 1) * 2 : 0);
		c.mem.writeU32(p + 4, text ? p + at : 0);
		if (text) c.mem.writeWString(p + at, text, text.length + 1);
	};
	switch (cls) {
		case 0: // ObjectBasicInformation
			return c.ret(
				putInfo(c, buf, len, pRet, 56, (p) => {
					c.mem.zero(p, 56);
					c.mem.writeU32(p + 4, info.access);
					c.mem.writeU32(p + 8, 1);
					c.mem.writeU32(p + 12, 2);
					c.mem.writeU32(p + 36, info.name ? 8 + (info.name.length + 1) * 2 : 0);
					c.mem.writeU32(p + 40, 96 + (info.type.length + 1) * 2);
				})
			);
		case 1: {
			// ObjectNameInformation
			const need = 8 + (info.name ? (info.name.length + 1) * 2 : 0);
			return c.ret(putInfo(c, buf, len, pRet, need, (p) => unicodeAt(p, info.name, 8)));
		}
		case 2: {
			// ObjectTypeInformation: OBJECT_TYPE_INFORMATION is 96 bytes on x86, the name follows
			const need = 96 + (info.type.length + 1) * 2;
			return c.ret(
				putInfo(c, buf, len, pRet, need, (p) => {
					c.mem.zero(p, 96);
					unicodeAt(p, info.type, 96);
					c.mem.writeU32(p + 8, 1);
					c.mem.writeU32(p + 12, 1);
					c.mem.writeU32(p + 80, 0x1f_ffff);
				})
			);
		}
		case 4: {
			// ObjectHandleFlagInformation { BOOLEAN Inherit; BOOLEAN ProtectFromClose; }
			const flags = stateOf(c).handleFlags.get(h >>> 0) ?? 0;
			return c.ret(
				putInfo(c, buf, len, pRet, 2, (p) => {
					c.mem.writeU8(p, flags & 1);
					c.mem.writeU8(p + 1, (flags >> 1) & 1);
				})
			);
		}
		default:
			return c.ret(STATUS_INVALID_INFO_CLASS);
	}
});
def(NT, both('SetInformationObject'), 4, (c) => {
	const [h, cls, buf, len] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (!handleInfo(c, h)) return c.ret(STATUS_INVALID_HANDLE);
	if (cls !== 4) return c.ret(STATUS_INVALID_INFO_CLASS);
	if (len < 2 || buf === 0) return c.ret(STATUS_INFO_LENGTH_MISMATCH);
	stateOf(c).handleFlags.set(h >>> 0, (c.mem.readU8(buf) ? 1 : 0) | (c.mem.readU8(buf + 1) ? 2 : 0));
	c.ret(STATUS_SUCCESS);
});

// ---------------------------------------------------------------------------
// object namespace: symbolic links and object directories from NtObjectManager

interface NsObject {
	type: string;
	name: string;
	fullPath: string | null;
	body: unknown;
}
const resolveNs = (c: CoverageCall, oa: number, followFinal: boolean): { status: number; obj: NsObject | null } => {
	const { name, root } = objectName(c, oa);
	let path = name;
	if (root !== 0) {
		const e = c.host.kernel.objectManager.handles.get<{ objectDirectory?: NsObject }>(root);
		const dir = e?.object.objectDirectory;
		if (!dir) return { status: STATUS_INVALID_HANDLE, obj: null };
		path = `${(dir.fullPath ?? '').replace(/\\$/, '')}\\${name}`;
	}
	if (!path) return { status: STATUS_OBJECT_NAME_INVALID, obj: null };
	path = path.replace(/^\\GLOBAL\?\?(?=\\|$)/i, '\\??');
	const r = c.host.kernel.objectManager.resolvePath(path, { followFinalSymlink: followFinal });
	if (r.status !== STATUS_SUCCESS || !r.object || r.remainingPath) {
		return { status: r.status !== STATUS_SUCCESS ? r.status : STATUS_OBJECT_NAME_NOT_FOUND, obj: null };
	}
	return { status: STATUS_SUCCESS, obj: r.object as unknown as NsObject };
};

def(NT, both('OpenSymbolicLinkObject'), 3, (c) => {
	const [ph, access, oa] = [c.arg(0), c.arg(1), c.arg(2)];
	if (ph === 0) return c.ret(STATUS_ACCESS_VIOLATION);
	const { status, obj } = resolveNs(c, oa, false);
	if (!obj) return c.ret(status);
	if (obj.type !== 'SymbolicLink') return c.ret(STATUS_OBJECT_TYPE_MISMATCH);
	const target = (obj.body as { target: string }).target;
	c.mem.writeU32(
		ph,
		c.host.kernel.objectManager.handles.allocate('SymbolicLink', { target, fullPath: obj.fullPath }, access)
	);
	c.ret(STATUS_SUCCESS);
});
def(NT, both('QuerySymbolicLinkObject'), 3, (c) => {
	const [h, us, pRet] = [c.arg(0), c.arg(1), c.arg(2)];
	const e = c.host.kernel.objectManager.handles.get<{ target: string }>(h, 'SymbolicLink');
	if (!e) return c.ret(STATUS_INVALID_HANDLE);
	const t = e.object.target;
	if (pRet !== 0) c.mem.writeU32(pRet, (t.length + 1) * 2);
	c.ret(fillUnicodeString(c, us, t));
});
def(NT, both('OpenDirectoryObject'), 3, (c) => {
	const [ph, access, oa] = [c.arg(0), c.arg(1), c.arg(2)];
	if (ph === 0) return c.ret(STATUS_ACCESS_VIOLATION);
	const { status, obj } = resolveNs(c, oa, true);
	if (!obj) return c.ret(status);
	if (obj.type !== 'Directory') return c.ret(STATUS_OBJECT_TYPE_MISMATCH);
	c.mem.writeU32(ph, c.host.kernel.objectManager.handles.allocate('Directory', { objectDirectory: obj }, access));
	c.ret(STATUS_SUCCESS);
});
// NtQueryDirectoryObject(Handle, Buffer, Length, ReturnSingleEntry, RestartScan, Context, ReturnLength):
// OBJECT_DIRECTORY_INFORMATION { UNICODE_STRING Name; UNICODE_STRING TypeName; } entries,
// a zeroed terminator, then the strings
def(NT, both('QueryDirectoryObject'), 7, (c) => {
	const [h, buf, len, single, restart, pCtx, pRet] = Array.from({ length: 7 }, (_, i) => c.arg(i));
	const e = c.host.kernel.objectManager.handles.get<{ objectDirectory?: NsObject }>(h, 'Directory');
	const dir = e?.object.objectDirectory;
	if (!dir) return c.ret(STATUS_INVALID_HANDLE);
	const children = [...(dir.body as { children: Map<string, NsObject> }).children.values()];
	let index = restart & 0xff || pCtx === 0 ? 0 : c.mem.readU32(pCtx);
	if (index >= children.length) return c.ret(STATUS_NO_MORE_ENTRIES);
	const take: NsObject[] = [];
	let need = 16;
	for (let i = index; i < children.length; i++) {
		const ch = children[i];
		const add = 16 + (ch.name.length + 1) * 2 + (ch.type.length + 1) * 2;
		if (need + add > len) break;
		take.push(ch);
		need += add;
		if (single & 0xff) break;
	}
	if (take.length === 0) {
		const ch = children[index];
		if (pRet !== 0) c.mem.writeU32(pRet, 32 + (ch.name.length + ch.type.length + 2) * 2);
		return c.ret(STATUS_BUFFER_TOO_SMALL);
	}
	let str = buf + (take.length + 1) * 16;
	take.forEach((ch, i) => {
		const p = buf + i * 16;
		for (const [off, text] of [
			[0, ch.name],
			[8, ch.type],
		] as const) {
			c.mem.writeU16(p + off, text.length * 2);
			c.mem.writeU16(p + off + 2, (text.length + 1) * 2);
			c.mem.writeU32(p + off + 4, str);
			c.mem.writeWString(str, text, text.length + 1);
			str += (text.length + 1) * 2;
		}
	});
	c.mem.zero(buf + take.length * 16, 16);
	index += take.length;
	if (pCtx !== 0) c.mem.writeU32(pCtx, index);
	if (pRet !== 0) c.mem.writeU32(pRet, need);
	c.ret(index < children.length && !(single & 0xff) ? STATUS_MORE_ENTRIES : STATUS_SUCCESS);
});

// LPC ports: no port server runs in this process, so no port name resolves and no port handle exists
def(NT, both('ConnectPort'), 8, (c) => c.ret(STATUS_OBJECT_NAME_NOT_FOUND));
def(NT, both('RequestWaitReplyPort'), 3, (c) => c.ret(STATUS_INVALID_HANDLE));
def(NT, both('RequestPort'), 2, (c) => c.ret(STATUS_INVALID_HANDLE));

// ---------------------------------------------------------------------------
// sections. A named section mapped twice returns the first view again, so two
// openers of one name share the same bytes the way two real views alias.

const SEC_IMAGE = 0x0100_0000;
const OBJ_OPENIF = 0x80;

const sectionHandle = (c: CoverageCall, s: SectionObject, access: number): number =>
	c.host.kernel.objectManager.handles.allocate('Section', { section: s, name: s.name }, access);

// NtCreateSection(PHANDLE, Access, POBJECT_ATTRIBUTES, PLARGE_INTEGER MaximumSize, PageProtection, AllocationAttributes, FileHandle)
def(NT, both('CreateSection'), 7, async (c) => {
	const [ph, access, oa, pSize, protect, attrs, hFile] = Array.from({ length: 7 }, (_, i) => c.arg(i));
	if (ph === 0) return c.ret(STATUS_ACCESS_VIOLATION);
	const st = stateOf(c);
	const { name, attributes } = objectName(c, oa);
	const key = name.toLowerCase();
	if (name && st.sections.has(key)) {
		if (!(attributes & OBJ_OPENIF)) return c.ret(STATUS_OBJECT_NAME_COLLISION);
		c.mem.writeU32(ph, sectionHandle(c, st.sections.get(key)!, access));
		return c.ret(STATUS_OBJECT_NAME_EXISTS);
	}
	let size = pSize !== 0 ? Number(c.mem.readU64(pSize)) : 0;
	let posixPath: string | null = null;
	if (hFile !== 0 && hFile !== 0xffff_ffff) {
		const f = fileRef(c, hFile);
		if (!f) return c.ret(STATUS_INVALID_HANDLE);
		posixPath = f.body.posixPath;
		const s = await statOf(c, posixPath);
		const fileSize = s?.size ?? 0;
		if (size === 0) size = fileSize;
		if (size === 0) return c.ret(0xc000_011e); // STATUS_MAPPED_FILE_SIZE_ZERO
		if (size > fileSize && (protect & 0xcc) !== 0) await resizeFile(c, posixPath, size);
	}
	const image = (attrs & SEC_IMAGE) !== 0;
	if (image) {
		if (!posixPath) return c.ret(STATUS_INVALID_PARAMETER);
		const head = (await c.host.kernel.fs.readFileBytes(posixPath)).subarray(0, 4096);
		const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
		if (head.length < 64 || dv.getUint16(0, true) !== 0x5a4d) return c.ret(0xc000_007b); // STATUS_INVALID_IMAGE_FORMAT
		const nt = dv.getUint32(0x3c, true);
		if (nt + 0x58 > head.length || dv.getUint32(nt, true) !== 0x4550) return c.ret(0xc000_007b);
		size = dv.getUint32(nt + 24 + 56, true); // SizeOfImage
	}
	if (size === 0) return c.ret(STATUS_INVALID_PARAMETER);
	const s: SectionObject = { size, posixPath, image, protect, name: name || null };
	if (name) st.sections.set(key, s);
	c.mem.writeU32(ph, sectionHandle(c, s, access));
	c.ret(STATUS_SUCCESS);
});
def(NT, both('OpenSection'), 3, (c) => {
	const [ph, access, oa] = [c.arg(0), c.arg(1), c.arg(2)];
	if (ph === 0) return c.ret(STATUS_ACCESS_VIOLATION);
	const { name } = objectName(c, oa);
	const s = stateOf(c).sections.get(name.toLowerCase());
	if (!name || !s) return c.ret(STATUS_OBJECT_NAME_NOT_FOUND);
	c.mem.writeU32(ph, sectionHandle(c, s, access));
	c.ret(STATUS_SUCCESS);
});

// image sections are laid out the way the loader would before fixups: headers, then each section at its RVA
const loadImageLayout = (c: CoverageCall, base: number, file: Uint8Array): number => {
	const dv = new DataView(file.buffer, file.byteOffset, file.byteLength);
	const nt = dv.getUint32(0x3c, true);
	const nsec = dv.getUint16(nt + 6, true);
	const optSize = dv.getUint16(nt + 20, true);
	const opt = nt + 24;
	const headers = dv.getUint32(opt + 60, true);
	c.mem.writeBytes(base, file.subarray(0, Math.min(headers, file.length)));
	for (let i = 0; i < nsec; i++) {
		const sh = opt + optSize + i * 40;
		const va = dv.getUint32(sh + 12, true);
		const rawSize = dv.getUint32(sh + 16, true);
		const rawPtr = dv.getUint32(sh + 20, true);
		if (rawSize && rawPtr < file.length)
			c.mem.writeBytes(base + va, file.subarray(rawPtr, Math.min(file.length, rawPtr + rawSize)));
	}
	return opt + 28 < file.length ? dv.getUint32(opt + 28, true) : 0; // ImageBase
};

// NtMapViewOfSection(Section, Process, PVOID *BaseAddress, ZeroBits, CommitSize, PLARGE_INTEGER SectionOffset,
//   PSIZE_T ViewSize, InheritDisposition, AllocationType, Win32Protect)
def(NT, both('MapViewOfSection'), 10, async (c) => {
	const [h, proc, pBase, , , pOffset, pViewSize, , , protect] = Array.from({ length: 10 }, (_, i) => c.arg(i));
	const e = c.host.kernel.objectManager.handles.get<{ section?: SectionObject }>(h, 'Section');
	const s = e?.object.section;
	if (!s) return c.ret(STATUS_INVALID_HANDLE);
	if (!isCurrentProcess(c, proc)) return c.ret(STATUS_ACCESS_DENIED);
	if (pBase === 0 || pViewSize === 0) return c.ret(STATUS_INVALID_PARAMETER);
	const st = stateOf(c);
	const offset = !s.image && pOffset !== 0 ? Number(c.mem.readU64(pOffset)) : 0;
	let size = c.mem.readU32(pViewSize);
	if (s.image || size === 0) size = s.size - offset;
	if (offset + size > s.size || size <= 0) return c.ret(0xc000_001f); // STATUS_INVALID_VIEW_SIZE
	if (s.name && c.mem.readU32(pBase) === 0) {
		for (const [base, v] of st.views) {
			if (v.section === s && v.offset === offset && v.size >= size) {
				v.refs++;
				c.mem.writeU32(pBase, base);
				c.mem.writeU32(pViewSize, (v.size + 0xfff) & ~0xfff);
				return c.ret(STATUS_SUCCESS);
			}
		}
	}
	const rounded = (size + 0xfff) & ~0xfff;
	const want = c.mem.readU32(pBase);
	const base = c.mem.virtualAlloc(want, rounded, MEM_COMMIT | MEM_RESERVE, protect || 4);
	if (base === 0) return c.ret(want !== 0 ? 0xc000_0018 : 0xc000_0017); // STATUS_CONFLICTING_ADDRESSES / STATUS_NO_MEMORY
	c.mem.zero(base, rounded);
	let status = STATUS_SUCCESS;
	if (s.posixPath) {
		const file = await c.host.kernel.fs.readFileBytes(s.posixPath);
		if (s.image) {
			if (loadImageLayout(c, base, file) !== base) status = STATUS_IMAGE_NOT_AT_BASE;
		} else if (offset < file.length) {
			c.mem.writeBytes(base, file.subarray(offset, Math.min(file.length, offset + size)));
		}
	}
	st.views.set(base, { section: s, offset, size, refs: 1 });
	c.mem.writeU32(pBase, base);
	c.mem.writeU32(pViewSize, rounded);
	c.ret(status);
});
// the last unmap of a writable file view writes its bytes back to the file
def(NT, both('UnmapViewOfSection'), 2, async (c) => {
	const [proc, base] = [c.arg(0), c.arg(1)];
	if (!isCurrentProcess(c, proc)) return c.ret(STATUS_ACCESS_DENIED);
	const st = stateOf(c);
	const v = st.views.get(base);
	if (!v) return c.ret(STATUS_NOT_MAPPED_VIEW);
	if (--v.refs > 0) return c.ret(STATUS_SUCCESS);
	st.views.delete(base);
	const s = v.section;
	if (s.posixPath && !s.image && (s.protect & 0xcc) !== 0) {
		const fs = c.host.kernel.fs;
		const file = await fs.readFileBytes(s.posixPath);
		const next = new Uint8Array(Math.max(file.length, v.offset + v.size));
		next.set(file);
		next.set(c.mem.readBytes(base, v.size), v.offset);
		await fs.writeFileBytes(s.posixPath, next);
	}
	c.mem.virtualFree(base, 0, MEM_RELEASE);
	c.ret(STATUS_SUCCESS);
});

// NtQueryVirtualMemory(Process, BaseAddress, Class, Buffer, Length, ReturnLength)
def(NT, both('QueryVirtualMemory'), 6, async (c) => {
	const [proc, addr, cls, buf, len, pRet] = Array.from({ length: 6 }, (_, i) => c.arg(i));
	if (!isCurrentProcess(c, proc)) return c.ret(STATUS_ACCESS_DENIED);
	if (cls === 0) {
		// MemoryBasicInformation: kernel32 VirtualQuery already walks the address space
		if (pRet !== 0) c.mem.writeU32(pRet, 28);
		if (len < 28 || buf === 0) return c.ret(STATUS_INFO_LENGTH_MISMATCH);
		const n = await c.callHle('kernel32.dll', 'VirtualQuery', [addr, buf, 28]);
		return c.ret(n === 0 ? STATUS_INVALID_PARAMETER : STATUS_SUCCESS);
	}
	if (cls === 2) return c.ret(STATUS_INVALID_ADDRESS); // MemoryMappedFilenameInformation: no file view there
	c.ret(STATUS_INVALID_INFO_CLASS);
});

// ---------------------------------------------------------------------------
// system-wide settings and queries

// timer resolution in 100 ns units: 15.625 ms coarsest, 0.5 ms finest
def(NT, both('QueryTimerResolution'), 3, (c) => {
	const [pMax, pMin, pCur] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pMax === 0 || pMin === 0 || pCur === 0) return c.ret(STATUS_ACCESS_VIOLATION);
	c.mem.writeU32(pMax, 156250);
	c.mem.writeU32(pMin, 5000);
	c.mem.writeU32(pCur, stateOf(c).timerResolution);
	c.ret(STATUS_SUCCESS);
});
def(NT, both('SetTimerResolution'), 3, (c) => {
	const [want, set, pCur] = [c.arg(0), c.arg(1) & 0xff, c.arg(2)];
	const st = stateOf(c);
	if (set) st.timerResolution = Math.min(156250, Math.max(5000, want));
	else st.timerResolution = 156250;
	if (pCur !== 0) c.mem.writeU32(pCur, st.timerResolution);
	c.ret(STATUS_SUCCESS);
});
// the classes without an input buffer are the plain NtQuerySystemInformation ones
def(NT, both('QuerySystemInformationEx'), 6, async (c) => {
	const [cls, , , buf, len, pRet] = Array.from({ length: 6 }, (_, i) => c.arg(i));
	c.ret(await c.callHle(NT, 'NtQuerySystemInformation', [cls, buf, len, pRet]));
});
defForward(NT, 'RtlGetNativeSystemInformation', NT, 'NtQuerySystemInformation');
def(NT, both('SetSystemInformation'), 3, (c) =>
	c.ret(c.arg(2) !== 0 && c.arg(1) === 0 ? STATUS_ACCESS_VIOLATION : STATUS_SUCCESS)
);
// no license store is present, so every named policy value is absent
def(NT, both('QueryLicenseValue'), 5, (c) => {
	const [pName, , , , pResult] = Array.from({ length: 5 }, (_, i) => c.arg(i));
	if (pName === 0) return c.ret(STATUS_INVALID_PARAMETER);
	if (pResult !== 0) c.mem.writeU32(pResult, 0);
	c.ret(STATUS_OBJECT_NAME_NOT_FOUND);
});
def(NT, both('CreatePagingFile'), 4, (c) =>
	c.ret(stateOf(c).enabledPrivileges.has(15) ? STATUS_SUCCESS : STATUS_PRIVILEGE_NOT_HELD)
);
def(NT, both('QueryDefaultLocale'), 2, (c) => {
	if (c.arg(1) === 0) return c.ret(STATUS_ACCESS_VIOLATION);
	const st = stateOf(c);
	c.mem.writeU32(c.arg(1), c.arg(0) & 0xff ? st.defaultLocale.user : st.defaultLocale.system);
	c.ret(STATUS_SUCCESS);
});
def(NT, both('SetDefaultLocale'), 2, (c) => {
	const st = stateOf(c);
	const lcid = c.arg(1) || 0x409;
	if (c.arg(0) & 0xff) st.defaultLocale.user = lcid;
	else st.defaultLocale.system = lcid;
	c.ret(STATUS_SUCCESS);
});
def(NT, both('SetDefaultUILanguage'), 1, (c) => {
	stateOf(c).uiLanguage = c.arg(0) & 0xffff || 0x409;
	c.ret(STATUS_SUCCESS);
});
def(NT, both('QueryDefaultUILanguage'), 1, (c) => {
	if (c.arg(0) === 0) return c.ret(STATUS_ACCESS_VIOLATION);
	c.mem.writeU16(c.arg(0), stateOf(c).uiLanguage);
	c.ret(STATUS_SUCCESS);
});
// POWER_ACTION: shutdown, reboot and power off go to NtShutdownSystem; there is no sleep state to enter
def(NT, both('InitiatePowerAction'), 4, async (c) => {
	const action = c.arg(0);
	if (action === 0) return c.ret(STATUS_SUCCESS);
	const map: Record<number, number> = { 4: 0, 5: 1, 6: 2 };
	if (map[action] === undefined) return c.ret(STATUS_NOT_SUPPORTED);
	if (!stateOf(c).enabledPrivileges.has(19)) return c.ret(STATUS_PRIVILEGE_NOT_HELD);
	c.ret(await c.callHle(NT, 'NtShutdownSystem', [map[action]]));
});
// kernel drivers cannot run here; with SeLoadDriverPrivilege enabled the load still fails
def(NT, both('LoadDriver'), 1, (c) => {
	if (!stateOf(c).enabledPrivileges.has(10)) return c.ret(STATUS_PRIVILEGE_NOT_HELD);
	const path = ntKeyToPath(readUnicodeString(c, c.arg(0)));
	c.ret(c.host.kernel.registry.hasKey(path) ? STATUS_DRIVER_UNABLE_TO_LOAD : STATUS_OBJECT_NAME_NOT_FOUND);
});
// NtAllocateUuids(PULARGE_INTEGER Time, PULONG Range, PULONG Sequence, PCHAR Seed): a block of
// 10000 time values (1 ms) from the 1582-10-15 epoch, a clock sequence and a random multicast node
def(NT, both('AllocateUuids'), 4, (c) => {
	const [pTime, pRange, pSeq, pSeed] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (pTime === 0 || pRange === 0 || pSeq === 0) return c.ret(STATUS_ACCESS_VIOLATION);
	const t = BigInt(Date.now()) * 10000n + 0x01b2_1dd2_1381_4000n;
	c.mem.writeU64(pTime, t);
	c.mem.writeU32(pRange, 10000);
	c.mem.writeU32(pSeq, Math.floor(Math.random() * 0x4000));
	if (pSeed !== 0) {
		for (let i = 0; i < 6; i++) c.mem.writeU8(pSeed + i, Math.floor(Math.random() * 256));
		c.mem.writeU8(pSeed, c.mem.readU8(pSeed) | 1);
	}
	c.ret(STATUS_SUCCESS);
});

// RtlGetVersion gives the compat profile's version numbers
const osVersion = async (c: CoverageCall): Promise<{ major: number; minor: number; build: number }> => {
	const p = c.scratch(284);
	try {
		c.mem.writeU32(p, 284);
		await c.callHle(NT, 'RtlGetVersion', [p]);
		return { major: c.mem.readU32(p + 4), minor: c.mem.readU32(p + 8), build: c.mem.readU32(p + 12) };
	} finally {
		c.mem.heapFree(p);
	}
};
def(NT, 'RtlGetProductInfo', 5, (c) => {
	const [major, , , , pType] = Array.from({ length: 5 }, (_, i) => c.arg(i));
	if (pType === 0) return c.ret(0);
	if (major < 6) {
		c.mem.writeU32(pType, 0); // PRODUCT_UNDEFINED
		return c.ret(0);
	}
	c.mem.writeU32(pType, 0x30); // PRODUCT_PROFESSIONAL
	c.ret(1);
});
def(NT, 'RtlGetDeviceFamilyInfoEnum', 3, async (c) => {
	const [pUap, pFamily, pForm] = [c.arg(0), c.arg(1), c.arg(2)];
	const v = await osVersion(c);
	if (pUap !== 0)
		c.mem.writeU64(pUap, (BigInt(v.major) << 48n) | (BigInt(v.minor) << 32n) | (BigInt(v.build & 0xffff) << 16n));
	if (pFamily !== 0) c.mem.writeU32(pFamily, 3); // DEVICEFAMILYINFOENUM_DESKTOP
	if (pForm !== 0) c.mem.writeU32(pForm, 0); // DEVICEFAMILYDEVICEFORM_UNKNOWN
	c.ret(0);
});
def(NT, ['RtlIsMultiSessionSku', 'RtlIsMultiUsersInSessionSku'], 0, (c) => c.ret(0));
def(NT, 'RtlCheckPortableOperatingSystem', 1, (c) => {
	if (c.arg(0) !== 0) c.mem.writeU8(c.arg(0), 0);
	c.ret(STATUS_SUCCESS);
});
def(NT, 'RtlAreLongPathsEnabled', 0, (c) => {
	const v = c.host.kernel.registry.queryValue(
		'HKLM\\System\\CurrentControlSet\\Control\\FileSystem',
		'LongPathsEnabled'
	);
	c.ret(v && v.type === RegValueType.REG_DWORD && v.data !== 0 ? 1 : 0);
});
// FILE_ATTRIBUTE_RECALL_ON_OPEN / RECALL_ON_DATA_ACCESS mark cloud placeholders
def(NT, 'RtlIsPartialPlaceholder', 2, (c) => c.ret(c.arg(0) & 0x0044_0000 ? 1 : 0));
// directory reparse tags carry the name-surrogate-free directory bit (0x10000000)
def(NT, 'RtlIsNonEmptyDirectoryReparsePointAllowed', 1, (c) => c.ret(c.arg(0) & 0x1000_0000 ? 1 : 0));
def(NT, 'RtlGetNtSystemRoot', 0, (c) => {
	const st = stateOf(c);
	if (st.systemRoot === 0) st.systemRoot = c.allocStr(c.host.env.get('SYSTEMROOT') ?? 'C:\\WINDOWS', true);
	c.ret(st.systemRoot);
});
def(NT, 'RtlFlushHeaps', 0, (c) => c.ret(0));
def(NT, 'RtlUnhandledExceptionFilter', 1, (c) => c.ret(0)); // EXCEPTION_CONTINUE_SEARCH
// Windows Error Reporting is not running; the report is accepted and dropped
def(NT, 'RtlReportException', 3, (c) => c.ret(c.arg(0) === 0 ? STATUS_INVALID_PARAMETER : STATUS_SUCCESS));
defCdecl(NT, ['DbgPrint', 'DbgPrintEx'], (c) => c.ret(STATUS_SUCCESS));
// no kernel debugger answers the prompt
def(NT, 'DbgPrompt', 3, (c) => {
	if (c.arg(1) !== 0 && c.arg(2) > 0) c.mem.writeU8(c.arg(1), 0);
	c.ret(0);
});

// MUI: one installed language, en-US
def(NT, 'RtlGetUserPreferredUILanguages', 5, (c) => {
	const [flags, , pCount, buf, pSize] = Array.from({ length: 5 }, (_, i) => c.arg(i));
	if (pCount === 0 || pSize === 0) return c.ret(STATUS_INVALID_PARAMETER);
	const text = flags & 0x4 ? '0409' : 'en-US'; // MUI_LANGUAGE_ID or MUI_LANGUAGE_NAME
	const need = text.length + 2;
	c.mem.writeU32(pCount, 1);
	const have = c.mem.readU32(pSize);
	c.mem.writeU32(pSize, need);
	if (buf === 0) return c.ret(STATUS_SUCCESS);
	if (have < need) return c.ret(STATUS_BUFFER_TOO_SMALL);
	c.mem.writeWString(buf, text, text.length + 1);
	c.mem.writeU16(buf + (text.length + 1) * 2, 0);
	c.ret(STATUS_SUCCESS);
});
def(NT, 'RtlpSetPreferredUILanguages', 3, (c) => c.ret(STATUS_SUCCESS));

// boot status data (bootstat.dat) kept per class so Set then Get round-trips
const BOOT_LOCK_HANDLE = 0x6a72_0001;
def(NT, 'RtlLockBootStatusData', 1, (c) => {
	if (c.arg(0) === 0) return c.ret(STATUS_INVALID_PARAMETER);
	c.mem.writeU32(c.arg(0), BOOT_LOCK_HANDLE);
	c.ret(STATUS_SUCCESS);
});
def(NT, 'RtlUnlockBootStatusData', 1, (c) =>
	c.ret(c.arg(0) === BOOT_LOCK_HANDLE ? STATUS_SUCCESS : STATUS_INVALID_HANDLE)
);
const bootStatusIo = (c: CoverageCall, get: boolean, cls: number, buf: number, size: number, pRet: number): number => {
	const st = stateOf(c);
	if (buf === 0) return STATUS_INVALID_PARAMETER;
	if (get) {
		const data = st.bootStatus.get(cls) ?? new Uint8Array(size);
		c.mem.zero(buf, size);
		c.mem.writeBytes(buf, data.subarray(0, size));
		if (pRet !== 0) c.mem.writeU32(pRet, Math.min(size, Math.max(data.length, size)));
	} else {
		st.bootStatus.set(cls, c.mem.readBytes(buf, size).slice());
		if (pRet !== 0) c.mem.writeU32(pRet, size);
	}
	return STATUS_SUCCESS;
};
def(NT, 'RtlGetSetBootStatusData', 6, (c) => {
	const [h, get, cls, buf, size, pRet] = Array.from({ length: 6 }, (_, i) => c.arg(i));
	if (h !== BOOT_LOCK_HANDLE) return c.ret(STATUS_INVALID_HANDLE);
	c.ret(bootStatusIo(c, (get & 0xff) !== 0, cls, buf, size, pRet));
});
def(NT, 'RtlGetSystemBootStatus', 4, (c) => c.ret(bootStatusIo(c, true, c.arg(0), c.arg(1), c.arg(2), c.arg(3))));
def(NT, 'RtlSetSystemBootStatus', 4, (c) => c.ret(bootStatusIo(c, false, c.arg(0), c.arg(1), c.arg(2), c.arg(3))));
// RtlPublishWnfStateData(WNF_STATE_NAME (8 bytes), TypeId, Buffer, Length, ExplicitScope)
def(NT, 'RtlPublishWnfStateData', 6, (c) => {
	const name = c.arg64(0).toString(16);
	const [buf, len] = [c.arg(3), c.arg(4)];
	if (len > 4096) return c.ret(STATUS_INVALID_PARAMETER);
	stateOf(c).wnf.set(name, buf !== 0 && len > 0 ? c.mem.readBytes(buf, len).slice() : new Uint8Array(0));
	c.ret(STATUS_SUCCESS);
});

// CM_PARTIAL_RESOURCE_DESCRIPTOR: Type, ShareDisposition, Flags(2), u at +4 (Start(8), Length(4))
def(NT, 'RtlCmDecodeMemIoResource', 2, (c) => {
	const [d, pStart] = [c.arg(0), c.arg(1)];
	const type = c.mem.readU8(d);
	const flags = c.mem.readU16(d + 2);
	let len = 0n;
	if (type === 1 || type === 3) len = BigInt(c.mem.readU32(d + 12));
	else if (type === 7) {
		const raw = BigInt(c.mem.readU32(d + 12));
		len = flags & 0x200 ? raw << 8n : flags & 0x400 ? raw << 16n : flags & 0x800 ? raw << 32n : 0n;
	}
	if (pStart !== 0) c.mem.writeU64(pStart, len ? c.mem.readU64(d + 4) : 0n);
	c.ret64(len);
});
// IO_RESOURCE_DESCRIPTOR: Option, Type, ShareDisposition, Spare1, Flags(2), Spare2(2), u at +8
// (Length, Alignment, MinimumAddress(8), MaximumAddress(8))
def(NT, 'RtlIoDecodeMemIoResource', 4, (c) => {
	const [d, pAlign, pMin, pMax] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const type = c.mem.readU8(d + 1);
	const flags = c.mem.readU16(d + 4);
	let len = 0n;
	let align = 0n;
	if (type === 1 || type === 3) {
		len = BigInt(c.mem.readU32(d + 8));
		align = BigInt(c.mem.readU32(d + 12));
	} else if (type === 7) {
		const shift = flags & 0x200 ? 8n : flags & 0x400 ? 16n : flags & 0x800 ? 32n : -1n;
		if (shift >= 0n) {
			len = BigInt(c.mem.readU32(d + 8)) << shift;
			align = BigInt(c.mem.readU32(d + 12)) << shift;
		}
	}
	const ok = len !== 0n;
	if (pAlign !== 0) c.mem.writeU64(pAlign, align);
	if (pMin !== 0) c.mem.writeU64(pMin, ok ? c.mem.readU64(d + 16) : 0n);
	if (pMax !== 0) c.mem.writeU64(pMax, ok ? c.mem.readU64(d + 24) : 0n);
	c.ret64(len);
});



// ---------------------------------------------------------------------------
// environment blocks: NAME=VALUE strings, each NUL-terminated, then an empty string.
// A NULL block means the process environment, which kernel32 keeps in host.env.

type EnvEntries = Array<[string, string]>;

export function parseEnvBlock(c: CoverageCall, p: number): EnvEntries {
	const out: EnvEntries = [];
	let q = p;
	for (let guard = 0; guard < 16384; guard++) {
		const s = c.mem.readWString(q, 32767);
		if (!s) break;
		const eq = s.indexOf('=', 1);
		out.push(eq > 0 ? [s.slice(0, eq), s.slice(eq + 1)] : [s, '']);
		q += (s.length + 1) * 2;
	}
	return out;
}
const envOf = (c: CoverageCall, p: number): EnvEntries => (p === 0 ? [...c.host.env] : parseEnvBlock(c, p));
const envGet = (entries: EnvEntries, name: string): string | undefined => {
	const u = name.toUpperCase();
	for (const [k, v] of entries) if (k.toUpperCase() === u) return v;
	return undefined;
};
const buildEnvBlock = (c: CoverageCall, entries: EnvEntries): number => {
	const strs = entries.map(([k, v]) => `${k}=${v}`);
	const chars = strs.reduce((n, s) => n + s.length + 1, 0) + 1;
	const p = c.mem.heapAlloc(Math.max(4, chars * 2), true);
	let q = p;
	for (const s of strs) {
		c.mem.writeWString(q, s, s.length + 1);
		q += (s.length + 1) * 2;
	}
	c.mem.writeU16(q, 0);
	return p;
};
const setProcessEnv = (c: CoverageCall, entries: EnvEntries): void => {
	c.host.env.clear();
	for (const [k, v] of entries) c.host.env.set(k.toUpperCase(), v);
};

def(NT, 'RtlCreateEnvironment', 2, (c) => {
	const [clone, pp] = [c.arg(0) & 0xff, c.arg(1)];
	if (pp === 0) return c.ret(STATUS_INVALID_PARAMETER);
	c.mem.writeU32(pp, buildEnvBlock(c, clone ? [...c.host.env] : []));
	c.ret(STATUS_SUCCESS);
});
def(NT, 'RtlDestroyEnvironment', 1, (c) => {
	if (c.arg(0) !== 0) c.mem.heapFree(c.arg(0));
	c.ret(STATUS_SUCCESS);
});
// the new block becomes the process environment; the old one is handed back as a block
def(NT, 'RtlSetCurrentEnvironment', 2, (c) => {
	const [block, pOld] = [c.arg(0), c.arg(1)];
	if (pOld !== 0) c.mem.writeU32(pOld, buildEnvBlock(c, [...c.host.env]));
	setProcessEnv(c, block !== 0 ? parseEnvBlock(c, block) : []);
	c.ret(STATUS_SUCCESS);
});
// RtlSetEnvironmentVariable(PWSTR *Environment, PUNICODE_STRING Name, PUNICODE_STRING Value): NULL Value deletes
def(NT, 'RtlSetEnvironmentVariable', 3, (c) => {
	const [pEnv, pName, pValue] = [c.arg(0), c.arg(1), c.arg(2)];
	const name = readUnicodeString(c, pName);
	if (!name || name.indexOf('=', 1) > 0) return c.ret(STATUS_INVALID_PARAMETER);
	const block = pEnv !== 0 ? c.mem.readU32(pEnv) : 0;
	const entries = pEnv === 0 ? [...c.host.env] : block !== 0 ? parseEnvBlock(c, block) : [];
	const u = name.toUpperCase();
	const idx = entries.findIndex(([k]) => k.toUpperCase() === u);
	if (pValue === 0) {
		if (idx >= 0) entries.splice(idx, 1);
	} else {
		const value = readUnicodeString(c, pValue);
		if (idx >= 0) entries[idx] = [entries[idx][0], value];
		else entries.push([name, value]);
	}
	if (pEnv === 0) {
		setProcessEnv(c, entries);
		return c.ret(STATUS_SUCCESS);
	}
	c.mem.writeU32(pEnv, buildEnvBlock(c, entries));
	if (block !== 0) c.mem.heapFree(block);
	c.ret(STATUS_SUCCESS);
});
// RtlQueryEnvironmentVariable_U(PWSTR Environment, PCUNICODE_STRING Name, PUNICODE_STRING Value)
def(NT, 'RtlQueryEnvironmentVariable_U', 3, (c) => {
	const [env, pName, pValue] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pName === 0 || pValue === 0) return c.ret(STATUS_INVALID_PARAMETER);
	const v = envGet(envOf(c, env), readUnicodeString(c, pName));
	if (v === undefined) return c.ret(STATUS_VARIABLE_NOT_FOUND);
	c.mem.writeU16(pValue, Math.min(0xffff, v.length * 2));
	if (v.length * 2 >= c.mem.readU16(pValue + 2)) return c.ret(STATUS_BUFFER_TOO_SMALL);
	const buf = c.mem.readU32(pValue + 4);
	writeWide(c, buf, v);
	c.mem.writeU16(buf + v.length * 2, 0);
	c.ret(STATUS_SUCCESS);
});
// RtlQueryEnvironmentVariable(Environment, Name, NameLength, Value, ValueLength, ReturnLength), lengths in characters
// LdrFindEntryForAddress(Address, TableEntry)
defBoth(NT, 'LdrFindEntryForAddress', 2, (c) => {
	const [addr, pEntry] = [c.arg(0), c.arg(1)];
	if (pEntry === 0) return c.ret(STATUS_INVALID_PARAMETER);
	const writeEntry = (val: number) => {
		if (c.x64) c.mem.writeU64(pEntry, BigInt(val >>> 0));
		else c.mem.writeU32(pEntry, val >>> 0);
	};
	const ldr = c.x64
		? Number(c.mem.readU64(PEB_ADDR + 0x18) & 0xffff_ffffn) >>> 0
		: c.mem.readU32(PEB_ADDR + 0x0c) >>> 0;
	if (ldr !== 0) {
		const head = (ldr + (c.x64 ? 0x10 : 0x0c)) >>> 0;
		const baseOff = c.x64 ? 0x30 : 0x18;
		const sizeOff = c.x64 ? 0x40 : 0x20;
		const readPtr = (p: number) =>
			c.x64 ? Number(c.mem.readU64(p) & 0xffff_ffffn) >>> 0 : c.mem.readU32(p) >>> 0;
		for (let e = readPtr(head), guard = 0; e !== head && e !== 0 && guard < 1024; e = readPtr(e), guard++) {
			const base = readPtr(e + baseOff);
			const size = c.mem.readU32(e + sizeOff) >>> 0;
			if (base !== 0 && addr >= base && addr < base + size) {
				writeEntry(e);
				return c.ret(STATUS_SUCCESS);
			}
		}
	}
	writeEntry(0);
	c.ret(0xc000_0135); // STATUS_DLL_NOT_FOUND
});

// LdrGetDllHandle(DllPath, DllCharacteristics, DllName, DllHandle)
defBoth(NT, 'LdrGetDllHandle', 4, (c) => {
	const pName = c.arg(2);
	const pHandle = c.arg(3);
	if (pName === 0 || pHandle === 0) return c.ret(STATUS_INVALID_PARAMETER);
	const name = readUnicodeString(c, pName);
	const found = c.host.moduleLookup?.findModule?.(name);
	const base = typeof found === 'number' ? found : (found?.loadBase ?? 0);
	if (base === 0) {
		if (c.x64) c.mem.writeU64(pHandle, 0n);
		else c.mem.writeU32(pHandle, 0);
		return c.ret(0xc000_0135); // STATUS_DLL_NOT_FOUND
	}
	if (c.x64) c.mem.writeU64(pHandle, BigInt(base));
	else c.mem.writeU32(pHandle, base >>> 0);
	c.ret(STATUS_SUCCESS);
});

defBoth(NT, 'RtlQueryEnvironmentVariable', 6, (c) => {
	const [env, pName, nameLen, buf, bufLen, pRet] = Array.from({ length: 6 }, (_, i) => c.arg(i));
	if (pName === 0 || pRet === 0) return c.ret(STATUS_INVALID_PARAMETER);
	let name = '';
	for (let i = 0; i < nameLen; i++) name += String.fromCharCode(c.mem.readU16(pName + i * 2));
	const writeRet = (val: number) => {
		if (c.x64) c.mem.writeU64(pRet, BigInt(val));
		else c.mem.writeU32(pRet, val);
	};
	const v = envGet(envOf(c, env), name);
	if (v === undefined) {
		writeRet(0);
		return c.ret(STATUS_VARIABLE_NOT_FOUND);
	}
	if (v.length >= bufLen || buf === 0) {
		writeRet(v.length + 1);
		return c.ret(STATUS_BUFFER_TOO_SMALL);
	}
	c.mem.writeWString(buf, v, v.length + 1);
	writeRet(v.length);
	c.ret(STATUS_SUCCESS);
});
// RtlExpandEnvironmentStrings_U(Environment, PCUNICODE_STRING Source, PUNICODE_STRING Destination, PULONG Length)
def(NT, 'RtlExpandEnvironmentStrings_U', 4, (c) => {
	const [env, pSrc, pDst, pLen] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const entries = envOf(c, env);
	const out = expandWith((n) => envGet(entries, n), readUnicodeString(c, pSrc));
	const bytes = (out.length + 1) * 2;
	if (pLen !== 0) c.mem.writeU32(pLen, bytes);
	if (pDst === 0 || bytes > c.mem.readU16(pDst + 2)) return c.ret(STATUS_BUFFER_TOO_SMALL);
	const buf = c.mem.readU32(pDst + 4);
	c.mem.writeWString(buf, out, out.length + 1);
	c.mem.writeU16(pDst, out.length * 2);
	c.ret(STATUS_SUCCESS);
});
// RtlExpandEnvironmentStrings(Environment, Source, SourceLength, Destination, DestinationLength, ReturnLength), in characters
def(NT, 'RtlExpandEnvironmentStrings', 6, (c) => {
	const [env, pSrc, srcLen, dst, dstLen, pRet] = Array.from({ length: 6 }, (_, i) => c.arg(i));
	let src = '';
	for (let i = 0; i < srcLen; i++) src += String.fromCharCode(c.mem.readU16(pSrc + i * 2));
	const entries = envOf(c, env);
	const out = expandWith((n) => envGet(entries, n), src.replace(/\0[\s\S]*$/, ''));
	if (pRet !== 0) c.mem.writeU32(pRet, out.length + 1);
	if (dst === 0 || out.length + 1 > dstLen) return c.ret(STATUS_BUFFER_TOO_SMALL);
	c.mem.writeWString(dst, out, out.length + 1);
	c.ret(STATUS_SUCCESS);
});

// ---------------------------------------------------------------------------
// OEM (code page 437) and ANSI (code page 1252) strings

const CP437_HIGH =
	'ÇüéâäàåçêëèïîìÄÅ' +
	'ÉæÆôöòûùÿÖÜ¢£¥₧ƒ' +
	'áíóúñÑªº¿⌐¬½¼¡«»' +
	'░▒▓│┤╡╢╖╕╣║╗╝╜╛┐' +
	'└┴┬├─┼╞╟╚╔╩╦╠═╬╧' +
	'╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀' +
	'αßΓπΣσµτΦΘΩδ∞φε∩' +
	'≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
const CP1252_80 = [
	0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8d, 0x017d,
	0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x9d,
	0x017e, 0x0178,
];
let oemReverse: Map<number, number> | null = null;
export const oemToChar = (b: number): string => (b < 0x80 ? String.fromCharCode(b) : CP437_HIGH[b - 0x80]);
export const charToOem = (ch: number): number => {
	if (ch < 0x80) return ch;
	if (!oemReverse) {
		oemReverse = new Map();
		for (let i = 0; i < 128; i++) oemReverse.set(CP437_HIGH.charCodeAt(i), 0x80 + i);
	}
	return oemReverse.get(ch) ?? 0x3f;
};
const ansiToChar = (b: number): number => (b >= 0x80 && b < 0xa0 ? CP1252_80[b - 0x80] : b);

def(NT, 'RtlCreateUnicodeString', 2, (c) => {
	if (c.arg(0) === 0) return c.ret(0);
	const s = c.mem.readWString(c.arg(1), 32766);
	allocUnicodeString(c, c.arg(0), s);
	c.ret(1);
});
def(NT, 'RtlCreateUnicodeStringFromAsciiz', 2, (c) => {
	if (c.arg(0) === 0) return c.ret(0);
	const raw = c.mem.readCString(c.arg(1), 32766);
	let s = '';
	for (let i = 0; i < raw.length; i++) s += String.fromCharCode(ansiToChar(raw.charCodeAt(i)));
	allocUnicodeString(c, c.arg(0), s);
	c.ret(1);
});
def(NT, 'RtlxAnsiStringToUnicodeSize', 1, (c) => c.ret(c.arg(0) === 0 ? 2 : (c.mem.readU16(c.arg(0)) + 1) * 2));
// RtlUnicodeStringToOemString(POEM_STRING Destination, PCUNICODE_STRING Source, BOOLEAN Allocate)
def(NT, 'RtlUnicodeStringToOemString', 3, (c) => {
	const [dst, src, alloc] = [c.arg(0), c.arg(1), c.arg(2) & 0xff];
	const s = readUnicodeString(c, src);
	const bytes = Uint8Array.from(s, (ch) => charToOem(ch.charCodeAt(0)));
	let buf = c.mem.readU32(dst + 4);
	let n = bytes.length;
	let status = STATUS_SUCCESS;
	if (alloc) {
		buf = c.mem.heapAlloc(n + 1, true);
		c.mem.writeU32(dst + 4, buf);
		c.mem.writeU16(dst + 2, n + 1);
	} else {
		const max = c.mem.readU16(dst + 2);
		if (n + 1 > max) {
			if (max === 0) return c.ret(STATUS_BUFFER_OVERFLOW);
			n = max - 1;
			status = STATUS_BUFFER_OVERFLOW;
		}
	}
	c.mem.writeBytes(buf, bytes.subarray(0, n));
	c.mem.writeU8(buf + n, 0);
	c.mem.writeU16(dst, n);
	c.ret(status);
});
// RtlOemStringToUnicodeString(PUNICODE_STRING Destination, PCOEM_STRING Source, BOOLEAN Allocate)
def(NT, 'RtlOemStringToUnicodeString', 3, (c) => {
	const [dst, src, alloc] = [c.arg(0), c.arg(1), c.arg(2) & 0xff];
	const s = Array.from(readCountedBytes(c, src), oemToChar).join('');
	if (alloc) {
		allocUnicodeString(c, dst, s);
		return c.ret(STATUS_SUCCESS);
	}
	c.ret(fillUnicodeString(c, dst, s) === STATUS_SUCCESS ? STATUS_SUCCESS : STATUS_BUFFER_OVERFLOW);
});
// RtlMultiByteToUnicodeN(PWCH Unicode, ULONG MaxBytes, PULONG BytesWritten, PCSTR MultiByte, ULONG Bytes): no NUL added
def(NT, 'RtlMultiByteToUnicodeN', 5, (c) => {
	const [dst, max, pWritten, src, n] = Array.from({ length: 5 }, (_, i) => c.arg(i));
	const count = Math.min(n, max >>> 1);
	for (let i = 0; i < count; i++) c.mem.writeU16(dst + i * 2, ansiToChar(c.mem.readU8(src + i)));
	if (pWritten !== 0) c.mem.writeU32(pWritten, count * 2);
	c.ret(STATUS_SUCCESS);
});
const upperByte = (b: number): number =>
	(b >= 0x61 && b <= 0x7a) || (b >= 0xe0 && b <= 0xfe && b !== 0xf7) ? b - 0x20 : b;
// RtlPrefixString(PSTRING String1, PSTRING String2, BOOLEAN CaseInsensitive): is String1 a prefix of String2
def(NT, 'RtlPrefixString', 3, (c) => {
	const a = readCountedBytes(c, c.arg(0));
	const b = readCountedBytes(c, c.arg(1));
	const ci = (c.arg(2) & 0xff) !== 0;
	if (a.length > b.length) return c.ret(0);
	for (let i = 0; i < a.length; i++) {
		const x = ci ? upperByte(a[i]) : a[i];
		const y = ci ? upperByte(b[i]) : b[i];
		if (x !== y) return c.ret(0);
	}
	c.ret(1);
});
// 8.3 rules: one dot, at most 8 + 3 characters, none of "*+,/:;<=>?[\]|, the dot not last;
// spaces are legal but reported
def(NT, 'RtlIsNameLegalDOS8Dot3', 3, (c) => {
	const [pName, pOem, pSpaces] = [c.arg(0), c.arg(1), c.arg(2)];
	const name = readUnicodeString(c, pName);
	if (name === '.' || name === '..') {
		if (pSpaces !== 0) c.mem.writeU8(pSpaces, 0);
		return c.ret(1);
	}
	const upper = name.toUpperCase();
	const oem = Array.from(upper, (ch) => charToOem(ch.charCodeAt(0)));
	if (oem.length === 0 || oem.length > 12 || oem.some((b, i) => b === 0x3f && upper[i] !== '?')) return c.ret(0);
	let dot = -1;
	let space = false;
	for (let i = 0; i < upper.length; i++) {
		const ch = upper[i];
		if (ch === ' ') space = true;
		else if (ch === '.') {
			if (dot !== -1) return c.ret(0);
			dot = i;
		} else if ('"*+,/:;<=>?[\\]|'.includes(ch) || ch.charCodeAt(0) < 0x20) return c.ret(0);
	}
	if (dot === -1 ? upper.length > 8 : dot === 0 || dot > 8 || upper.length - dot > 4 || dot === upper.length - 1) {
		return c.ret(0);
	}
	if (pSpaces !== 0) c.mem.writeU8(pSpaces, space ? 1 : 0);
	if (pOem !== 0) {
		const max = c.mem.readU16(pOem + 2);
		const buf = c.mem.readU32(pOem + 4);
		if (buf !== 0 && max >= oem.length) {
			c.mem.writeBytes(buf, Uint8Array.from(oem));
			c.mem.writeU16(pOem, oem.length);
		}
	}
	c.ret(1);
});

// ---------------------------------------------------------------------------
// generic tables. RTL_GENERIC_TABLE (x86, 40 bytes): TableRoot, InsertOrderList (Flink, Blink),
// OrderedPointer, WhichOrderedElement, NumberGenericTableElements (+20), CompareRoutine (+24),
// AllocateRoutine (+28), FreeRoutine (+32), TableContext (+36). Each element is allocated through
// the guest routine with a 24-byte header (splay links, list entry, 8-byte alignment) before the
// user data. The order lives on the host side; the guest fields stay consistent for readers.

const GT_HEADER = 24;
const GENERIC_LESS = 0;
const GENERIC_GREATER = 1;

const tableNodes = (c: CoverageCall, table: number): number[] => {
	const st = stateOf(c);
	let nodes = st.genericTables.get(table);
	if (!nodes) st.genericTables.set(table, (nodes = []));
	return nodes;
};
const syncTable = (c: CoverageCall, table: number, nodes: number[]): void => {
	c.mem.writeU32(table, nodes[0] ?? 0);
	c.mem.writeU32(table + 20, nodes.length);
};
// binary search by guest comparison; returns [index, found]
const tableFind = async (c: CoverageCall, table: number, nodes: number[], key: number): Promise<[number, boolean]> => {
	const cmp = c.mem.readU32(table + 24);
	let lo = 0;
	let hi = nodes.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		const r = await c.callGuest(cmp, [table, key, nodes[mid] + GT_HEADER]);
		if (r === GENERIC_LESS) hi = mid;
		else if (r === GENERIC_GREATER) lo = mid + 1;
		else return [mid, true];
	}
	return [lo, false];
};

def(NT, 'RtlInitializeGenericTable', 5, (c) => {
	const [table, cmp, alloc, free, ctx] = Array.from({ length: 5 }, (_, i) => c.arg(i));
	c.mem.zero(table, 40);
	c.mem.writeU32(table + 4, table + 4);
	c.mem.writeU32(table + 8, table + 4);
	c.mem.writeU32(table + 12, table + 4);
	c.mem.writeU32(table + 24, cmp);
	c.mem.writeU32(table + 28, alloc);
	c.mem.writeU32(table + 32, free);
	c.mem.writeU32(table + 36, ctx);
	stateOf(c).genericTables.set(table, []);
	c.ret(0);
});
// RtlInsertElementGenericTable(Table, Buffer, BufferSize, PBOOLEAN NewElement)
def(NT, 'RtlInsertElementGenericTable', 4, async (c) => {
	const [table, buf, size, pNew] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const nodes = tableNodes(c, table);
	const [idx, found] = await tableFind(c, table, nodes, buf);
	if (found) {
		if (pNew !== 0) c.mem.writeU8(pNew, 0);
		return c.ret(nodes[idx] + GT_HEADER);
	}
	const node = await c.callGuest(c.mem.readU32(table + 28), [table, size + GT_HEADER]);
	if (node === 0) return c.ret(0);
	c.mem.zero(node, GT_HEADER);
	c.mem.copyBlock(node + GT_HEADER, buf, size);
	// insertion order list: append before the head
	const head = table + 4;
	const tail = c.mem.readU32(head + 4);
	c.mem.writeU32(node + 12, head);
	c.mem.writeU32(node + 16, tail);
	c.mem.writeU32(tail, node + 12);
	c.mem.writeU32(head + 4, node + 12);
	nodes.splice(idx, 0, node);
	syncTable(c, table, nodes);
	if (pNew !== 0) c.mem.writeU8(pNew, 1);
	c.ret(node + GT_HEADER);
});
def(NT, 'RtlLookupElementGenericTable', 2, async (c) => {
	const [table, buf] = [c.arg(0), c.arg(1)];
	const nodes = tableNodes(c, table);
	const [idx, found] = await tableFind(c, table, nodes, buf);
	c.ret(found ? nodes[idx] + GT_HEADER : 0);
});
def(NT, 'RtlDeleteElementGenericTable', 2, async (c) => {
	const [table, buf] = [c.arg(0), c.arg(1)];
	const nodes = tableNodes(c, table);
	const [idx, found] = await tableFind(c, table, nodes, buf);
	if (!found) return c.ret(0);
	const node = nodes[idx];
	const flink = c.mem.readU32(node + 12);
	const blink = c.mem.readU32(node + 16);
	c.mem.writeU32(blink, flink);
	c.mem.writeU32(flink + 4, blink);
	nodes.splice(idx, 1);
	syncTable(c, table, nodes);
	await c.callGuest(c.mem.readU32(table + 32), [table, node]);
	c.ret(1);
});
def(NT, 'RtlNumberGenericTableElements', 1, (c) => c.ret(c.mem.readU32(c.arg(0) + 20)));
def(NT, 'RtlIsGenericTableEmpty', 1, (c) => c.ret(c.mem.readU32(c.arg(0) + 20) === 0 ? 1 : 0));
def(NT, 'RtlGetElementGenericTable', 2, (c) => {
	const nodes = tableNodes(c, c.arg(0));
	const i = c.arg(1);
	c.ret(i < nodes.length ? nodes[i] + GT_HEADER : 0);
});
// RestartKey holds the node last returned; NULL starts from the smallest element
def(NT, 'RtlEnumerateGenericTableWithoutSplaying', 2, (c) => {
	const [table, pKey] = [c.arg(0), c.arg(1)];
	const nodes = tableNodes(c, table);
	const last = pKey !== 0 ? c.mem.readU32(pKey) : 0;
	const i = last === 0 ? 0 : nodes.indexOf(last) + 1;
	if (i <= 0 && last !== 0) return c.ret(0);
	const node = nodes[i] ?? 0;
	if (pKey !== 0) c.mem.writeU32(pKey, node);
	c.ret(node ? node + GT_HEADER : 0);
});
// Restart TRUE returns the first element; FALSE the one after OrderedPointer's position
def(NT, 'RtlEnumerateGenericTable', 2, (c) => {
	const [table, restart] = [c.arg(0), c.arg(1) & 0xff];
	const nodes = tableNodes(c, table);
	const i = restart ? 0 : c.mem.readU32(table + 16);
	const node = nodes[i] ?? 0;
	c.mem.writeU32(table + 16, node ? i + 1 : i);
	c.ret(node ? node + GT_HEADER : 0);
});

// ---------------------------------------------------------------------------
// PE headers of a mapped image

const ntHeaderOf = (c: CoverageCall, base: number): number => {
	if (base === 0 || !c.mem.isMapped(base, 64) || c.mem.readU16(base) !== 0x5a4d) return 0;
	const nt = base + c.mem.readU32(base + 0x3c);
	if (!c.mem.isMapped(nt, 24) || c.mem.readU32(nt) !== 0x4550) return 0;
	return nt >>> 0;
};
def(NT, 'RtlImageNtHeader', 1, (c) => c.ret(ntHeaderOf(c, c.arg(0) & ~1)));
// RtlImageDirectoryEntryToData(Base, MappedAsImage, DirectoryEntry, PULONG Size). Bit 0 of Base
// marks a file mapped as data, as LoadLibraryEx(LOAD_LIBRARY_AS_DATAFILE) hands it out.
def(NT, 'RtlImageDirectoryEntryToData', 4, (c) => {
	const [rawBase, asImage, entry, pSize] = [c.arg(0), c.arg(1) & 0xff, c.arg(2) & 0xffff, c.arg(3)];
	const base = rawBase & ~1;
	const image = asImage !== 0 && (rawBase & 1) === 0;
	const nt = ntHeaderOf(c, base);
	if (nt === 0) return c.ret(0);
	const opt = nt + 24;
	const magic = c.mem.readU16(opt);
	const dirs = magic === 0x20b ? opt + 112 : opt + 96;
	const count = c.mem.readU32(magic === 0x20b ? opt + 108 : opt + 92);
	if (entry >= count) return c.ret(0);
	const rva = c.mem.readU32(dirs + entry * 8);
	const size = c.mem.readU32(dirs + entry * 8 + 4);
	if (rva === 0) return c.ret(0);
	if (pSize !== 0) c.mem.writeU32(pSize, size);
	if (image || rva < c.mem.readU32(opt + 60)) return c.ret((base + rva) >>> 0);
	// a file layout: find the section holding the RVA and use its raw offset
	const nsec = c.mem.readU16(nt + 6);
	const secs = opt + c.mem.readU16(nt + 20);
	for (let i = 0; i < nsec; i++) {
		const sh = secs + i * 40;
		const va = c.mem.readU32(sh + 12);
		const vsize = Math.max(c.mem.readU32(sh + 8), c.mem.readU32(sh + 16));
		if (rva >= va && rva < va + vsize) return c.ret((base + c.mem.readU32(sh + 20) + rva - va) >>> 0);
	}
	c.ret(0);
});
// RTL_PROCESS_MODULES { ULONG NumberOfModules; RTL_PROCESS_MODULE_INFORMATION Modules[] (284 bytes each) }
// from the PEB loader list, or the main image when the list is empty
def(NT, 'LdrQueryProcessModuleInformation', 3, async (c) => {
	const [buf, size, pRet] = [c.arg(0), c.arg(1), c.arg(2)];
	const mods: Array<{ base: number; size: number; path: string }> = [];
	const ldr = c.mem.readU32(PEB_ADDR + 0x0c);
	if (ldr !== 0) {
		const head = ldr + 0x0c;
		for (
			let e = c.mem.readU32(head), guard = 0;
			e !== head && e !== 0 && guard < 1024;
			e = c.mem.readU32(e), guard++
		) {
			mods.push({ base: c.mem.readU32(e + 24), size: c.mem.readU32(e + 32), path: readUnicodeString(c, e + 36) });
		}
	}
	if (mods.length === 0) {
		const base = c.mem.readU32(PEB_ADDR + 8);
		const nt = ntHeaderOf(c, base);
		mods.push({ base, size: nt ? c.mem.readU32(nt + 24 + 56) : 0, path: await mainImagePath(c) });
	}
	const need = 4 + mods.length * 284;
	if (pRet !== 0) c.mem.writeU32(pRet, need);
	if (size < need || buf === 0) return c.ret(STATUS_INFO_LENGTH_MISMATCH);
	c.mem.writeU32(buf, mods.length);
	mods.forEach((m, i) => {
		const p = buf + 4 + i * 284;
		c.mem.zero(p, 284);
		c.mem.writeU32(p + 4, m.base);
		c.mem.writeU32(p + 8, m.base);
		c.mem.writeU32(p + 12, m.size);
		c.mem.writeU16(p + 20, i);
		c.mem.writeU16(p + 22, i);
		c.mem.writeU16(p + 24, 0xffff);
		const path = m.path.slice(0, 255);
		c.mem.writeU16(p + 26, path.lastIndexOf('\\') + 1);
		for (let k = 0; k < path.length; k++) c.mem.writeU8(p + 28 + k, path.charCodeAt(k) & 0xff);
	});
	c.ret(STATUS_SUCCESS);
});

// ---------------------------------------------------------------------------
// DOS and NT path names

const DOS_DEVICE = /^(?:.*[\\/])?(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.[^\\/]*)?\s*(?::)?$/i;

export function dosToNtPath(c: CoverageCall, dos: string): string | null {
	if (!dos) return null;
	if (/^\\\\[?.]\\/.test(dos)) return `\\??\\${dos.slice(4)}`;
	const dev = DOS_DEVICE.exec(dos);
	if (dev && !/^[A-Za-z]:\\?$/.test(dos)) return `\\??\\${dev[1].toUpperCase()}`;
	const full = c.fullPath(dos);
	if (full.startsWith('\\\\')) return `\\??\\UNC\\${full.slice(2)}`;
	return `\\??\\${full}`;
}

// RTL_RELATIVE_NAME_U { UNICODE_STRING RelativeName; HANDLE ContainingDirectory; PVOID CurDirRef; }:
// an empty relative name tells the caller to open the full NT name
const dosPathToNt = (c: CoverageCall): number => {
	const [pDos, pNt, ppPart, pRel] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (pNt === 0) return STATUS_INVALID_PARAMETER;
	const nt = dosToNtPath(c, pDos !== 0 ? c.mem.readWString(pDos, 32767) : '');
	if (nt === null) return STATUS_OBJECT_NAME_INVALID;
	if (nt.length >= 32767) return 0xc000_0106; // STATUS_NAME_TOO_LONG
	allocUnicodeString(c, pNt, nt);
	if (ppPart !== 0) {
		const slash = nt.lastIndexOf('\\');
		c.mem.writeU32(
			ppPart,
			slash < nt.length - 1 && !nt.endsWith(':') ? c.mem.readU32(pNt + 4) + (slash + 1) * 2 : 0
		);
	}
	if (pRel !== 0) c.mem.zero(pRel, 16);
	return STATUS_SUCCESS;
};
def(NT, ['RtlDosPathNameToNtPathName_U_WithStatus', 'RtlDosPathNameToRelativeNtPathName_U_WithStatus'], 4, (c) =>
	c.ret(dosPathToNt(c))
);
def(NT, 'RtlDosPathNameToRelativeNtPathName_U', 4, (c) => c.ret(dosPathToNt(c) === STATUS_SUCCESS ? 1 : 0));
def(NT, 'RtlReleaseRelativeName', 1, (c) => c.ret(0));
// RtlNtPathNameToDosPathName(Flags, PRTL_UNICODE_STRING_BUFFER Path, PULONG Disposition, PWSTR *FilePart):
// the DOS form is never longer, so it is rewritten in place in Path->String
def(NT, 'RtlNtPathNameToDosPathName', 4, (c) => {
	const [flags, pPath, pDisp, ppPart] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (flags !== 0 || pPath === 0) return c.ret(STATUS_INVALID_PARAMETER);
	const nt = readUnicodeString(c, pPath);
	let dos = nt;
	let disp = 4; // RTL_NT_PATH_NAME_TO_DOS_PATH_NAME_ALREADY_DOS
	if (/^\\(\?\?|GLOBAL\?\?)\\UNC\\/i.test(nt)) {
		dos = `\\\\${nt.slice(nt.toUpperCase().indexOf('\\UNC\\') + 5)}`;
		disp = 2;
	} else if (/^\\(\?\?|GLOBAL\?\?)\\[A-Za-z]:/i.test(nt)) {
		dos = nt.slice(nt.indexOf('\\', 1) + 1);
		disp = 3;
	} else if (/^\\(\?\?|GLOBAL\?\?)\\/i.test(nt)) {
		disp = 1; // RTL_NT_PATH_NAME_TO_DOS_PATH_NAME_AMBIGUOUS
	}
	if (dos !== nt) {
		const buf = c.mem.readU32(pPath + 4);
		writeWide(c, buf, dos);
		c.mem.writeU16(buf + dos.length * 2, 0);
		c.mem.writeU16(pPath, dos.length * 2);
	}
	if (pDisp !== 0) c.mem.writeU32(pDisp, disp);
	if (ppPart !== 0) {
		const slash = dos.lastIndexOf('\\');
		c.mem.writeU32(ppPart, slash >= 0 && slash < dos.length - 1 ? c.mem.readU32(pPath + 4) + (slash + 1) * 2 : 0);
	}
	c.ret(STATUS_SUCCESS);
});
// RTL_BUFFER (x86): Buffer, StaticBuffer, Size, StaticSize, ReservedForAllocatedSize, ReservedForIMalloc
def(NT, 'RtlpEnsureBufferSize', 3, (c) => {
	const [, rb, need] = [c.arg(0), c.arg(1), c.arg(2)];
	if (rb === 0) return c.ret(STATUS_INVALID_PARAMETER);
	const size = c.mem.readU32(rb + 8);
	if (need <= size) return c.ret(STATUS_SUCCESS);
	const old = c.mem.readU32(rb);
	const fresh = c.mem.heapAlloc(need, true);
	if (fresh === 0) return c.ret(0xc000_0017); // STATUS_NO_MEMORY
	if (old !== 0 && size > 0) c.mem.copyBlock(fresh, old, size);
	if (old !== 0 && old !== c.mem.readU32(rb + 4)) c.mem.heapFree(old);
	c.mem.writeU32(rb, fresh);
	c.mem.writeU32(rb + 8, need);
	c.mem.writeU32(rb + 16, need);
	c.ret(STATUS_SUCCESS);
});

// ---------------------------------------------------------------------------
// IP addresses and GUIDs as text

export function ipv6ToString(b: Uint8Array): string {
	const w = Array.from({ length: 8 }, (_, i) => (b[i * 2] << 8) | b[i * 2 + 1]);
	const v4 = (i: number): string => `${b[i]}.${b[i + 1]}.${b[i + 2]}.${b[i + 3]}`;
	if (w.slice(0, 5).every((x) => x === 0) && w[5] === 0xffff) return `::ffff:${v4(12)}`;
	if (w.slice(0, 6).every((x) => x === 0) && w[6] !== 0) return `::${v4(12)}`;
	let bestAt = -1;
	let bestLen = 1;
	for (let i = 0; i < 8;) {
		if (w[i] !== 0) {
			i++;
			continue;
		}
		let j = i;
		while (j < 8 && w[j] === 0) j++;
		if (j - i > bestLen) {
			bestAt = i;
			bestLen = j - i;
		}
		i = j;
	}
	const hex = w.map((x) => x.toString(16));
	if (bestAt < 0) return hex.join(':');
	return `${hex.slice(0, bestAt).join(':')}::${hex.slice(bestAt + bestLen).join(':')}`;
}
const putAddressString = (c: CoverageCall, text: string, buf: number, pLen: number): number => {
	const need = text.length + 1;
	if (buf === 0 || c.mem.readU32(pLen) < need) {
		c.mem.writeU32(pLen, need);
		return STATUS_INVALID_PARAMETER;
	}
	c.mem.writeWString(buf, text, need);
	c.mem.writeU32(pLen, need);
	return STATUS_SUCCESS;
};
const ntohs = (v: number): number => ((v & 0xff) << 8) | ((v >> 8) & 0xff);
def(NT, 'RtlIpv4AddressToStringExW', 4, (c) => {
	const [pAddr, port, buf, pLen] = [c.arg(0), c.arg(1) & 0xffff, c.arg(2), c.arg(3)];
	if (pAddr === 0 || pLen === 0) return c.ret(STATUS_INVALID_PARAMETER);
	let text = Array.from(c.mem.readBytes(pAddr, 4)).join('.');
	if (port) text += `:${ntohs(port)}`;
	c.ret(putAddressString(c, text, buf, pLen));
});
def(NT, 'RtlIpv6AddressToStringExW', 5, (c) => {
	const [pAddr, scope, port, buf, pLen] = [c.arg(0), c.arg(1), c.arg(2) & 0xffff, c.arg(3), c.arg(4)];
	if (pAddr === 0 || pLen === 0) return c.ret(STATUS_INVALID_PARAMETER);
	let text = ipv6ToString(c.mem.readBytes(pAddr, 16));
	if (scope) text += `%${scope}`;
	if (port) text = `[${text}]:${ntohs(port)}`;
	c.ret(putAddressString(c, text, buf, pLen));
});
def(NT, 'RtlGUIDFromString', 2, (c) => {
	const s = readUnicodeString(c, c.arg(0));
	if (!/^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/i.test(s) || c.arg(1) === 0) {
		return c.ret(STATUS_INVALID_PARAMETER);
	}
	writeGuid(c.mem, c.arg(1), s);
	c.ret(STATUS_SUCCESS);
});
def(NT, 'RtlStringFromGUID', 2, (c) => {
	if (c.arg(0) === 0 || c.arg(1) === 0) return c.ret(STATUS_INVALID_PARAMETER);
	allocUnicodeString(c, c.arg(1), readGuid(c.mem, c.arg(0)));
	c.ret(STATUS_SUCCESS);
});

// ---------------------------------------------------------------------------
// secure CRT functions ntdll exports (cdecl, errno results)

const EINVAL = 22;
const ERANGE = 34;
const STRUNCATE = 80;
const TRUNCATE = 0xffff_ffff;

defCdecl(NT, 'memmove_s', (c) => {
	const [dst, size, src, count] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (count === 0) return c.ret(0);
	if (dst === 0 || src === 0) return c.ret(EINVAL);
	if (size < count) return c.ret(ERANGE);
	c.mem.copyBlock(dst, src, count);
	c.ret(0);
});
defCdecl(NT, 'wcsncpy_s', (c) => {
	const [dst, size, src, count] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (count === 0 && dst === 0 && size === 0) return c.ret(0);
	if (dst === 0 || size === 0) return c.ret(EINVAL);
	if (src === 0) {
		c.mem.writeU16(dst, 0);
		return c.ret(EINVAL);
	}
	let s = c.mem.readWString(src, Math.min(count === TRUNCATE ? size : count, 0x7fff_ffff));
	if (count !== TRUNCATE) s = s.slice(0, count);
	if (s.length + 1 > size) {
		if (count !== TRUNCATE) {
			c.mem.writeU16(dst, 0);
			return c.ret(ERANGE);
		}
		c.mem.writeWString(dst, s.slice(0, size - 1), size);
		return c.ret(STRUNCATE);
	}
	c.mem.writeWString(dst, s, s.length + 1);
	c.ret(0);
});
defCdecl(NT, 'wcscat_s', (c) => {
	const [dst, size, src] = [c.arg(0), c.arg(1), c.arg(2)];
	if (dst === 0 || size === 0) return c.ret(EINVAL);
	if (src === 0) {
		c.mem.writeU16(dst, 0);
		return c.ret(EINVAL);
	}
	const dlen = c.mem.wcslenFast(dst, size);
	if (dlen >= size) {
		c.mem.writeU16(dst, 0);
		return c.ret(EINVAL);
	}
	const s = c.mem.readWString(src, 0x7fff_ffff);
	if (dlen + s.length + 1 > size) {
		c.mem.writeU16(dst, 0);
		return c.ret(ERANGE);
	}
	c.mem.writeWString(dst + dlen * 2, s, s.length + 1);
	c.ret(0);
});
const intToWide = (c: CoverageCall, value: number, signed: boolean): void => {
	const [buf, size, radix] = [c.arg(1), c.arg(2), c.arg(3)];
	if (buf === 0 || size === 0) return c.ret(EINVAL);
	if (radix < 2 || radix > 36) {
		c.mem.writeU16(buf, 0);
		return c.ret(EINVAL);
	}
	const neg = signed && radix === 10 && (value | 0) < 0;
	const text = neg ? `-${Math.abs(value | 0).toString(10)}` : (value >>> 0).toString(radix);
	if (text.length + 1 > size) {
		c.mem.writeU16(buf, 0);
		return c.ret(ERANGE);
	}
	c.mem.writeWString(buf, text, text.length + 1);
	c.ret(0);
};
defCdecl(NT, '_itow_s', (c) => intToWide(c, c.arg(0), true));
defCdecl(NT, '_ultow_s', (c) => intToWide(c, c.arg(0), false));
// _splitpath(path, drive, dir, fname, ext) with _MAX_DRIVE 3 and _MAX_DIR/_MAX_FNAME/_MAX_EXT 256
defCdecl(NT, '_splitpath', (c) => {
	const [pPath, pDrive, pDir, pName, pExt] = Array.from({ length: 5 }, (_, i) => c.arg(i));
	let p = c.mem.readCString(pPath, 1024);
	let drive = '';
	if (p.length >= 2 && p[1] === ':') {
		drive = p.slice(0, 2);
		p = p.slice(2);
	}
	const slash = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
	const dir = p.slice(0, slash + 1);
	const file = p.slice(slash + 1);
	const dot = file.lastIndexOf('.');
	const name = dot >= 0 ? file.slice(0, dot) : file;
	const ext = dot >= 0 ? file.slice(dot) : '';
	if (pDrive !== 0) c.mem.writeCString(pDrive, drive, 3);
	if (pDir !== 0) c.mem.writeCString(pDir, dir, 256);
	if (pName !== 0) c.mem.writeCString(pName, name, 256);
	if (pExt !== 0) c.mem.writeCString(pExt, ext, 256);
	c.ret(0);
});
// wcstok_s(str, delimiters, context): the context keeps the position between calls
defCdecl(NT, 'wcstok_s', (c) => {
	const [str, pDelim, pCtx] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pDelim === 0 || pCtx === 0) return c.ret(0);
	let p = str !== 0 ? str : c.mem.readU32(pCtx);
	if (p === 0) return c.ret(0);
	const delim = c.mem.readWString(pDelim, 256);
	while (c.mem.readU16(p) !== 0 && delim.includes(String.fromCharCode(c.mem.readU16(p)))) p += 2;
	if (c.mem.readU16(p) === 0) {
		c.mem.writeU32(pCtx, p);
		return c.ret(0);
	}
	const start = p;
	while (c.mem.readU16(p) !== 0 && !delim.includes(String.fromCharCode(c.mem.readU16(p)))) p += 2;
	if (c.mem.readU16(p) !== 0) {
		c.mem.writeU16(p, 0);
		p += 2;
	}
	c.mem.writeU32(pCtx, p);
	c.ret(start);
});
// bsearch_s(key, base, num, width, compare(context, key, element), context)
defCdecl(NT, 'bsearch_s', async (c) => {
	const [key, base, num, width, cmp, ctx] = Array.from({ length: 6 }, (_, i) => c.arg(i));
	if (num === 0 || cmp === 0) return c.ret(0);
	let lo = 0;
	let hi = num - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		const el = (base + mid * width) >>> 0;
		const r = (await c.callGuest(cmp, [ctx, key, el], true)) | 0;
		if (r === 0) return c.ret(el);
		if (r < 0) hi = mid - 1;
		else lo = mid + 1;
	}
	c.ret(0);
});
// _vsnprintf_s(buffer, sizeOfBuffer, count, format, argptr) over ntdll's own _vsnprintf
defCdecl(NT, '_vsnprintf_s', async (c) => {
	const [buf, size, count, fmt, va] = Array.from({ length: 5 }, (_, i) => c.arg(i));
	if (buf === 0 || size === 0 || fmt === 0) return c.ret(0xffff_ffff);
	const limit = count === TRUNCATE ? size - 1 : Math.min(count, size - 1);
	const n = (await c.callHle(NT, '_vsnprintf', [buf, limit, fmt, va])) | 0;
	if (n >= 0 && n < limit) return c.ret(n);
	if (n === limit && count !== TRUNCATE && count <= size - 1) {
		c.mem.writeU8(buf + n, 0);
		return c.ret(n);
	}
	if (count === TRUNCATE) {
		c.mem.writeU8(buf + limit, 0);
		return c.ret(0xffff_ffff);
	}
	c.mem.writeU8(buf, 0);
	c.ret(0xffff_ffff);
});
// swscanf_s takes a buffer size after every %c, %s and %[ destination; dropping those
// sizes leaves the argument list ntdll's swscanf reads
export function stripScanfSizes(format: string, args: number[]): number[] {
	const out: number[] = [];
	let ai = 0;
	for (let i = 0; i < format.length; i++) {
		if (format[i] !== '%') continue;
		i++;
		if (format[i] === '%') continue;
		let suppress = false;
		if (format[i] === '*') {
			suppress = true;
			i++;
		}
		while (i < format.length && /[0-9]/.test(format[i])) i++;
		while (i < format.length && /[hlLwIjtz0-9]/.test(format[i])) i++;
		const conv = format[i];
		if (conv === '[') {
			i++;
			if (format[i] === '^') i++;
			if (format[i] === ']') i++;
			while (i < format.length && format[i] !== ']') i++;
		}
		if (suppress) continue;
		out.push(args[ai++] ?? 0);
		if ('cCsS['.includes(conv)) ai++;
	}
	return [...out, ...args.slice(ai)];
}
defCdecl(NT, 'swscanf_s', async (c) => {
	const [src, fmt] = [c.arg(0), c.arg(1)];
	if (src === 0 || fmt === 0) return c.ret(0xffff_ffff);
	const rest = Array.from({ length: 32 }, (_, i) => c.arg(2 + i));
	const args = stripScanfSizes(c.mem.readWString(fmt, 1024), rest);
	c.ret(await c.callHle(NT, 'swscanf', [src, fmt, ...args.slice(0, 32)]));
});

// RTL_HANDLE_TABLE (32-bit): MaximumNumberOfHandles, SizeOfHandleTableEntry, Reserved[2],
// FreeHandles, CommittedHandles, UnCommittedHandles, MaxReservedHandles. Each entry starts
// with a ULONG whose bit 0 marks it allocated. ReactOS uxtheme keeps its theme handles in
// one; without these every OpenThemeData failed and the session fell back to the classic look.
def(NT, 'RtlInitializeHandleTable', 3, (c) => {
	const [count, size, table] = [c.arg(0), c.arg(1), c.arg(2)];
	if (table === 0) return c.ret(0);
	const entrySize = Math.max(4, size);
	const base = count > 0 ? c.mem.heapAlloc(count * entrySize, true) : 0;
	c.mem.writeU32(table, count);
	c.mem.writeU32(table + 4, entrySize);
	c.mem.writeU32(table + 8, 0);
	c.mem.writeU32(table + 12, 0);
	c.mem.writeU32(table + 16, base);
	c.mem.writeU32(table + 20, base);
	c.mem.writeU32(table + 24, base + count * entrySize);
	c.mem.writeU32(table + 28, base + count * entrySize);
	c.ret(0);
});
def(NT, 'RtlDestroyHandleTable', 1, (c) => {
	const table = c.arg(0);
	if (table !== 0) {
		const base = c.mem.readU32(table + 20);
		if (base !== 0) c.mem.heapFree(base);
		c.mem.zero(table, 32);
	}
	c.ret(0);
});
def(NT, 'RtlAllocateHandle', 2, (c) => {
	const [table, pIndex] = [c.arg(0), c.arg(1)];
	if (table === 0) return c.ret(0);
	const count = c.mem.readU32(table);
	const size = c.mem.readU32(table + 4);
	const base = c.mem.readU32(table + 20);
	for (let i = 0; i < count; i++) {
		const entry = (base + i * size) >>> 0;
		if ((c.mem.readU32(entry) & 1) === 0) {
			c.mem.zero(entry, size);
			c.mem.writeU32(entry, 1);
			if (pIndex !== 0) c.mem.writeU32(pIndex, i);
			return c.ret(entry);
		}
	}
	c.ret(0);
});
const rtlHandleIndex = (c: CoverageCall, table: number, handle: number): number => {
	if (table === 0 || handle === 0) return -1;
	const size = c.mem.readU32(table + 4);
	const base = c.mem.readU32(table + 20);
	const off = (handle - base) | 0;
	if (size === 0 || off < 0 || off % size !== 0 || off / size >= c.mem.readU32(table)) return -1;
	return (c.mem.readU32(handle) & 1) !== 0 ? off / size : -1;
};
def(NT, 'RtlIsValidHandle', 2, (c) => c.ret(rtlHandleIndex(c, c.arg(0), c.arg(1)) >= 0 ? 1 : 0));
def(NT, 'RtlFreeHandle', 2, (c) => {
	const [table, handle] = [c.arg(0), c.arg(1)];
	if (rtlHandleIndex(c, table, handle) < 0) return c.ret(0);
	c.mem.zero(handle, c.mem.readU32(table + 4));
	c.ret(1);
});
def(NT, 'RtlIsValidIndexHandle', 3, (c) => {
	const [table, index, pHandle] = [c.arg(0), c.arg(1), c.arg(2)];
	if (table === 0 || index >= c.mem.readU32(table)) return c.ret(0);
	const entry = (c.mem.readU32(table + 20) + index * c.mem.readU32(table + 4)) >>> 0;
	if ((c.mem.readU32(entry) & 1) === 0) return c.ret(0);
	if (pHandle !== 0) c.mem.writeU32(pHandle, entry);
	c.ret(1);
});
