// advapi32 exports without another handler in the Win32 HLE: security
// descriptor, SID and ACL accessors over the documented layouts, well-known
// SIDs, file and named-object security queries, RegQueryValue, the event log
// and ETW calls a process makes when nobody is tracing, and service process
// entry points.
//
// The session runs as an administrator without backup and restore privileges
// enabled, so hive load, save and restore fail with ERROR_PRIVILEGE_NOT_HELD.

import { CoverageCall, def } from './apiCoverageCore';

const ADV = 'advapi32.dll';
const aw = (stem: string): string[] => [`${stem}A`, `${stem}W`];
const ERROR_SUCCESS = 0;
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_ACCESS_DENIED = 5;
const ERROR_INVALID_HANDLE = 6;
const ERROR_NOT_SUPPORTED = 50;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_INSUFFICIENT_BUFFER = 122;
const ERROR_PRIVILEGE_NOT_HELD = 1314;
const ERROR_FAILED_SERVICE_CONTROLLER_CONNECT = 1063;
const ERROR_WMI_GUID_NOT_FOUND = 4200;
const ERROR_WMI_INSTANCE_NOT_FOUND = 4201;
const SE_SELF_RELATIVE = 0x8000;
const SE_DACL_PRESENT = 0x0004;
const SE_SACL_PRESENT = 0x0010;

// ---------------------------------------------------------------------------
// SIDs: Revision, SubAuthorityCount, IdentifierAuthority[6] (big endian), SubAuthority[]

const sidLength = (c: CoverageCall, p: number): number => 8 + 4 * c.mem.readU8(p + 1);

export function sidBytes(text: string): Uint8Array | null {
	const m = /^S-1-(\d+)((?:-\d+)*)$/.exec(text);
	if (!m) return null;
	const subs = m[2] ? m[2].slice(1).split('-').map(Number) : [];
	const out = new Uint8Array(8 + subs.length * 4);
	out[0] = 1;
	out[1] = subs.length;
	const ia = Number(m[1]);
	for (let i = 0; i < 6; i++) out[2 + i] = Math.floor(ia / Math.pow(256, 5 - i)) & 0xff;
	const dv = new DataView(out.buffer);
	subs.forEach((v, i) => dv.setUint32(8 + i * 4, v >>> 0, true));
	return out;
}

def(ADV, 'GetSidSubAuthorityCount', 1, (c) => c.ret(c.arg(0) === 0 ? 0 : c.arg(0) + 1));
def(ADV, 'GetSidSubAuthority', 2, (c) => c.ret(c.arg(0) === 0 ? 0 : c.arg(0) + 8 + 4 * c.arg(1)));
def(ADV, 'GetSidIdentifierAuthority', 1, (c) => c.ret(c.arg(0) === 0 ? 0 : c.arg(0) + 2));
def(ADV, 'GetSidLengthRequired', 1, (c) => c.ret(8 + 4 * (c.arg(0) & 0xff)));
def(ADV, 'InitializeSid', 3, (c) => {
	const [sid, ia, n] = [c.arg(0), c.arg(1), c.arg(2) & 0xff];
	if (sid === 0 || ia === 0 || n > 15) return c.fail(ERROR_INVALID_PARAMETER);
	c.mem.writeU8(sid, 1);
	c.mem.writeU8(sid + 1, n);
	c.mem.copyBlock(sid + 2, ia, 6);
	c.mem.zero(sid + 8, n * 4);
	c.ok();
});
def(ADV, 'EqualPrefixSid', 2, (c) => {
	const [a, b] = [c.arg(0), c.arg(1)];
	const n = c.mem.readU8(a + 1);
	if (n !== c.mem.readU8(b + 1)) return c.ret(0);
	const len = 8 + 4 * Math.max(0, n - 1);
	c.ret(c.mem.compareBlock(a, b, len) === 0 ? 1 : 0);
});

// WELL_KNOWN_SID_TYPE values for the SIDs programs ask for
const WELL_KNOWN: Record<number, string> = {
	0: 'S-1-0-0',
	1: 'S-1-1-0',
	2: 'S-1-2-0',
	3: 'S-1-3-0',
	4: 'S-1-3-1',
	5: 'S-1-3-2',
	6: 'S-1-3-3',
	7: 'S-1-5',
	8: 'S-1-5-1',
	9: 'S-1-5-2',
	10: 'S-1-5-3',
	11: 'S-1-5-4',
	12: 'S-1-5-6',
	13: 'S-1-5-7',
	14: 'S-1-5-8',
	15: 'S-1-5-9',
	16: 'S-1-5-10',
	17: 'S-1-5-11',
	18: 'S-1-5-12',
	19: 'S-1-5-13',
	22: 'S-1-5-18',
	23: 'S-1-5-19',
	24: 'S-1-5-20',
	25: 'S-1-5-32',
	26: 'S-1-5-32-544',
	27: 'S-1-5-32-545',
	28: 'S-1-5-32-546',
	29: 'S-1-5-32-547',
	30: 'S-1-5-32-548',
	31: 'S-1-5-32-549',
	32: 'S-1-5-32-550',
	33: 'S-1-5-32-551',
	34: 'S-1-5-32-552',
	35: 'S-1-5-32-554',
	36: 'S-1-5-32-555',
	37: 'S-1-5-32-556',
	66: 'S-1-16-0',
	67: 'S-1-16-4096',
	68: 'S-1-16-8192',
	69: 'S-1-16-12288',
	70: 'S-1-16-16384',
	84: 'S-1-15-2-1',
};
def(ADV, 'CreateWellKnownSid', 4, (c) => {
	const [type, , sid, pcb] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const text = WELL_KNOWN[type];
	if (text === undefined || pcb === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const bytes = sidBytes(text)!;
	const have = c.mem.readU32(pcb);
	c.mem.writeU32(pcb, bytes.length);
	if (sid === 0 || have < bytes.length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.mem.writeBytes(sid, bytes);
	c.ok();
});

// ---------------------------------------------------------------------------
// security descriptors (absolute: pointers; self-relative: offsets from the start)

const sdField = (c: CoverageCall, sd: number, off: number): number => {
	const v = c.mem.readU32(sd + off);
	if (v === 0) return 0;
	return c.mem.readU16(sd + 2) & SE_SELF_RELATIVE ? sd + v : v;
};
def(ADV, ['GetSecurityDescriptorOwner', 'GetSecurityDescriptorGroup'], 3, (c) => {
	const sd = c.arg(0);
	if (sd === 0 || c.mem.readU8(sd) !== 1) return c.fail(1338); // ERROR_INVALID_SECURITY_DESCR
	const ctl = c.mem.readU16(sd + 2);
	const owner = c.fn.endsWith('Owner');
	if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), sdField(c, sd, owner ? 4 : 8));
	if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), ctl & (owner ? 1 : 2) ? 1 : 0); // SE_OWNER_DEFAULTED / SE_GROUP_DEFAULTED
	c.ok();
});
def(ADV, ['GetSecurityDescriptorDacl', 'GetSecurityDescriptorSacl'], 4, (c) => {
	const sd = c.arg(0);
	if (sd === 0 || c.mem.readU8(sd) !== 1) return c.fail(1338);
	const ctl = c.mem.readU16(sd + 2);
	const dacl = c.fn.endsWith('Dacl');
	const present = (ctl & (dacl ? SE_DACL_PRESENT : SE_SACL_PRESENT)) !== 0;
	if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), present ? 1 : 0);
	if (present && c.arg(2) !== 0) c.mem.writeU32(c.arg(2), sdField(c, sd, dacl ? 16 : 12));
	if (present && c.arg(3) !== 0) c.mem.writeU32(c.arg(3), ctl & (dacl ? 8 : 0x20) ? 1 : 0);
	c.ok();
});
def(ADV, 'SetSecurityDescriptorSacl', 4, (c) => {
	const sd = c.arg(0);
	if (sd === 0 || c.mem.readU16(sd + 2) & SE_SELF_RELATIVE) return c.fail(1338);
	let ctl = c.mem.readU16(sd + 2) & ~(SE_SACL_PRESENT | 0x20);
	if (c.arg(1)) ctl |= SE_SACL_PRESENT | (c.arg(3) ? 0x20 : 0);
	c.mem.writeU16(sd + 2, ctl);
	c.mem.writeU32(sd + 12, c.arg(1) ? c.arg(2) : 0);
	c.ok();
});
def(ADV, 'GetSecurityDescriptorControl', 3, (c) => {
	const sd = c.arg(0);
	if (sd === 0) return c.fail(1338);
	if (c.arg(1) !== 0) c.mem.writeU16(c.arg(1), c.mem.readU16(sd + 2));
	if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), c.mem.readU8(sd));
	c.ok();
});
const aclSize = (c: CoverageCall, acl: number): number => (acl === 0 ? 0 : c.mem.readU16(acl + 2));
const sdLength = (c: CoverageCall, sd: number): number => {
	let n = 20;
	const owner = sdField(c, sd, 4);
	const group = sdField(c, sd, 8);
	if (owner) n += sidLength(c, owner);
	if (group) n += sidLength(c, group);
	n += aclSize(c, sdField(c, sd, 12)) + aclSize(c, sdField(c, sd, 16));
	return n;
};
def(ADV, 'GetSecurityDescriptorLength', 1, (c) => c.ret(c.arg(0) === 0 ? 0 : sdLength(c, c.arg(0))));
def(ADV, 'IsValidSecurityDescriptor', 1, (c) => c.ret(c.arg(0) !== 0 && c.mem.readU8(c.arg(0)) === 1 ? 1 : 0));

// self-relative copy: header, owner, group, SACL, DACL
const makeSelfRelative = (c: CoverageCall, sd: number, out: number): number => {
	const parts: Array<[number, number, number]> = [];
	let pos = 20;
	for (const [off, len] of [
		[4, (p: number) => sidLength(c, p)],
		[8, (p: number) => sidLength(c, p)],
		[12, (p: number) => aclSize(c, p)],
		[16, (p: number) => aclSize(c, p)],
	] as const) {
		const p = sdField(c, sd, off);
		if (p !== 0) {
			parts.push([off, p, pos]);
			pos += len(p);
		}
	}
	if (out !== 0) {
		c.mem.zero(out, 20);
		c.mem.writeU8(out, 1);
		c.mem.writeU16(out + 2, c.mem.readU16(sd + 2) | SE_SELF_RELATIVE);
		for (const [off, p, at] of parts) {
			const len = off < 12 ? sidLength(c, p) : aclSize(c, p);
			c.mem.copyBlock(out + at, p, len);
			c.mem.writeU32(out + off, at);
		}
	}
	return pos;
};
def(ADV, 'MakeSelfRelativeSD', 3, (c) => {
	const [sd, out, pcb] = [c.arg(0), c.arg(1), c.arg(2)];
	if (sd === 0 || pcb === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const need = makeSelfRelative(c, sd, 0);
	const have = c.mem.readU32(pcb);
	c.mem.writeU32(pcb, need);
	if (out === 0 || have < need) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	makeSelfRelative(c, sd, out);
	c.ok();
});

// a self-relative descriptor: owner and group Administrators, DACL granting Everyone full access
const defaultSd = (): Uint8Array => {
	const admins = sidBytes('S-1-5-32-544')!;
	const everyone = sidBytes('S-1-1-0')!;
	const aceLen = 8 + everyone.length;
	const aclLen = 8 + aceLen;
	const total = 20 + admins.length * 2 + aclLen;
	const b = new Uint8Array(total);
	const dv = new DataView(b.buffer);
	b[0] = 1;
	dv.setUint16(2, SE_SELF_RELATIVE | SE_DACL_PRESENT, true);
	dv.setUint32(4, 20, true);
	dv.setUint32(8, 20 + admins.length, true);
	dv.setUint32(16, 20 + admins.length * 2, true);
	b.set(admins, 20);
	b.set(admins, 20 + admins.length);
	const acl = 20 + admins.length * 2;
	b[acl] = 2;
	dv.setUint16(acl + 2, aclLen, true);
	dv.setUint16(acl + 4, 1, true);
	b[acl + 8] = 0; // ACCESS_ALLOWED_ACE_TYPE
	b[acl + 9] = 3; // OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE
	dv.setUint16(acl + 10, aceLen, true);
	dv.setUint32(acl + 12, 0x1f01ff, true); // FILE_ALL_ACCESS
	b.set(everyone, acl + 16);
	return b;
};
def(ADV, aw('GetFileSecurity'), 5, async (c) => {
	const [, , sd, len, pNeed] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (!(await c.exists(c.fullPath(c.argStr(0))))) return c.fail(ERROR_FILE_NOT_FOUND);
	const bytes = defaultSd();
	if (pNeed !== 0) c.mem.writeU32(pNeed, bytes.length);
	if (sd === 0 || len < bytes.length) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	c.mem.writeBytes(sd, bytes);
	c.ok();
});
def(ADV, aw('SetFileSecurity'), 3, async (c) =>
	(await c.exists(c.fullPath(c.argStr(0)))) ? c.ok() : c.fail(ERROR_FILE_NOT_FOUND)
);
// GetNamedSecurityInfo returns pointers into one LocalAlloc'd descriptor
def(ADV, aw('GetNamedSecurityInfo'), 8, async (c) => {
	const [ppOwner, ppGroup, ppDacl, ppSacl, ppSd] = [c.arg(3), c.arg(4), c.arg(5), c.arg(6), c.arg(7)];
	const bytes = defaultSd();
	const sd = await c.callHle('kernel32.dll', 'LocalAlloc', [0x40, bytes.length]);
	if (sd === 0) return c.ret(8);
	c.mem.writeBytes(sd, bytes);
	const dv = new DataView(bytes.buffer);
	if (ppOwner !== 0) c.mem.writeU32(ppOwner, sd + dv.getUint32(4, true));
	if (ppGroup !== 0) c.mem.writeU32(ppGroup, sd + dv.getUint32(8, true));
	if (ppDacl !== 0) c.mem.writeU32(ppDacl, sd + dv.getUint32(16, true));
	if (ppSacl !== 0) c.mem.writeU32(ppSacl, 0);
	if (ppSd !== 0) c.mem.writeU32(ppSd, sd);
	c.ret(ERROR_SUCCESS);
});
def(ADV, aw('SetNamedSecurityInfo'), 7, (c) => c.ret(ERROR_SUCCESS));
def(ADV, aw('TreeResetNamedSecurityInfo'), 11, (c) => c.ret(ERROR_SUCCESS));
def(ADV, aw('GetInheritanceSource'), 10, (c) => c.ret(ERROR_NOT_SUPPORTED));

// ---------------------------------------------------------------------------
// ACLs: AclRevision, Sbz1, AclSize, AceCount, Sbz2, then ACEs (AceType, AceFlags, AceSize, ...)

const acePtr = (c: CoverageCall, acl: number, idx: number): number => {
	let p = acl + 8;
	for (let i = 0; i < idx; i++) p += c.mem.readU16(p + 2);
	return p;
};
const aclUsed = (c: CoverageCall, acl: number): number => acePtr(c, acl, c.mem.readU16(acl + 4)) - acl;
def(ADV, 'GetAce', 3, (c) => {
	const [acl, idx, pp] = [c.arg(0), c.arg(1), c.arg(2)];
	if (acl === 0 || idx >= c.mem.readU16(acl + 4)) return c.fail(ERROR_INVALID_PARAMETER);
	if (pp !== 0) c.mem.writeU32(pp, acePtr(c, acl, idx));
	c.ok();
});
// AclRevisionInformation 1 {AclRevision}; AclSizeInformation 2 {AceCount, AclBytesInUse, AclBytesFree}
def(ADV, 'GetAclInformation', 4, (c) => {
	const [acl, info, len, cls] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (acl === 0 || info === 0) return c.fail(ERROR_INVALID_PARAMETER);
	if (cls === 1) {
		if (len < 4) return c.fail(ERROR_INSUFFICIENT_BUFFER);
		c.mem.writeU32(info, c.mem.readU8(acl));
		return c.ok();
	}
	if (cls === 2) {
		if (len < 12) return c.fail(ERROR_INSUFFICIENT_BUFFER);
		const used = aclUsed(c, acl);
		c.mem.writeU32(info, c.mem.readU16(acl + 4));
		c.mem.writeU32(info + 4, used);
		c.mem.writeU32(info + 8, Math.max(0, c.mem.readU16(acl + 2) - used));
		return c.ok();
	}
	c.fail(ERROR_INVALID_PARAMETER);
});
def(ADV, 'AddAce', 5, (c) => {
	const [acl, , start, list, len] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (acl === 0 || list === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const count = c.mem.readU16(acl + 4);
	const used = aclUsed(c, acl);
	if (used + len > c.mem.readU16(acl + 2)) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	let added = 0;
	for (let p = list; p < list + len; p += c.mem.readU16(p + 2) || len) added++;
	const at = acePtr(c, acl, start === 0xffff_ffff || start > count ? count : start);
	const tail = c.mem.readBytes(at, acl + used - at).slice();
	c.mem.copyBlock(at, list, len);
	c.mem.writeBytes(at + len, tail);
	c.mem.writeU16(acl + 4, count + added);
	c.ok();
});
def(ADV, 'AddAccessDeniedAce', 4, (c) => {
	const [acl, , mask, sid] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (acl === 0 || sid === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const sl = sidLength(c, sid);
	const used = aclUsed(c, acl);
	if (used + 8 + sl > c.mem.readU16(acl + 2)) return c.fail(ERROR_INSUFFICIENT_BUFFER);
	// deny ACEs go first: shift the list
	const tail = c.mem.readBytes(acl + 8, used - 8).slice();
	c.mem.writeU8(acl + 8, 1); // ACCESS_DENIED_ACE_TYPE
	c.mem.writeU8(acl + 9, 0);
	c.mem.writeU16(acl + 10, 8 + sl);
	c.mem.writeU32(acl + 12, mask);
	c.mem.copyBlock(acl + 16, sid, sl);
	c.mem.writeBytes(acl + 16 + sl, tail);
	c.mem.writeU16(acl + 4, c.mem.readU16(acl + 4) + 1);
	c.ok();
});
// GENERIC_MAPPING: GenericRead, GenericWrite, GenericExecute, GenericAll
def(ADV, 'MapGenericMask', 2, (c) => {
	const [pm, map] = [c.arg(0), c.arg(1)];
	if (pm === 0 || map === 0) return c.ret(0);
	let m = c.mem.readU32(pm);
	const gens: Array<[number, number]> = [
		[0x8000_0000, 0],
		[0x4000_0000, 4],
		[0x2000_0000, 8],
		[0x1000_0000, 12],
	];
	for (const [bit, off] of gens) if (m & bit) m = (m & ~bit) | c.mem.readU32(map + off);
	c.mem.writeU32(pm, m >>> 0);
	c.ret(0);
});
// the session is an administrator: every requested access is granted
def(ADV, 'AccessCheck', 8, (c) => {
	const [, , desired, mapping, , , pGranted, pStatus] = [
		c.arg(0),
		c.arg(1),
		c.arg(2),
		c.arg(3),
		c.arg(4),
		c.arg(5),
		c.arg(6),
		c.arg(7),
	];
	let m = desired;
	if (mapping !== 0) {
		if (m & 0x8000_0000) m = (m & ~0x8000_0000) | c.mem.readU32(mapping);
		if (m & 0x4000_0000) m = (m & ~0x4000_0000) | c.mem.readU32(mapping + 4);
		if (m & 0x2000_0000) m = (m & ~0x2000_0000) | c.mem.readU32(mapping + 8);
		if (m & 0x1000_0000) m = (m & ~0x1000_0000) | c.mem.readU32(mapping + 12);
	}
	if (m & 0x0200_0000) m = (m & ~0x0200_0000) | 0x1f01ff; // MAXIMUM_ALLOWED
	if (pGranted !== 0) c.mem.writeU32(pGranted, m >>> 0);
	if (pStatus !== 0) c.mem.writeU32(pStatus, 1);
	c.ok();
});
def(ADV, 'PrivilegeCheck', 3, (c) => {
	if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), 1);
	c.ok();
});
def(ADV, 'ImpersonateSelf', 1, (c) => c.ok());
def(ADV, 'SetTokenInformation', 4, (c) => c.ok());

// ---------------------------------------------------------------------------
// registry

def(ADV, aw('RegLoadKey'), 3, (c) => c.ret(ERROR_PRIVILEGE_NOT_HELD));
def(ADV, aw('RegUnLoadKey'), 2, (c) => c.ret(ERROR_PRIVILEGE_NOT_HELD));
def(ADV, aw('RegSaveKey'), 3, (c) => c.ret(ERROR_PRIVILEGE_NOT_HELD));
def(ADV, aw('RegRestoreKey'), 3, (c) => c.ret(ERROR_PRIVILEGE_NOT_HELD));
def(ADV, aw('RegReplaceKey'), 4, (c) => c.ret(ERROR_PRIVILEGE_NOT_HELD));

// ---------------------------------------------------------------------------
// event log and ETW with no listener

let nextEventSource = 0x6a60_0000;
def(ADV, aw('RegisterEventSource'), 2, (c) => c.ret((nextEventSource += 4) >>> 0));
def(ADV, 'DeregisterEventSource', 1, (c) => c.ok());
def(ADV, aw('ReportEvent'), 9, (c) => (c.arg(0) === 0 ? c.fail(ERROR_INVALID_HANDLE) : c.ok()));
def(ADV, 'EventSetInformation', 5, (c) => c.ret(ERROR_SUCCESS));
// REGHANDLE is 64-bit: two stack slots on x86
def(ADV, 'EventWriteTransfer', 7, (c) => c.ret(ERROR_SUCCESS));
def(ADV, 'EventEnabled', 3, (c) => c.ret(0));
def(ADV, 'EventActivityIdControl', 2, (c) => {
	if (c.arg(1) !== 0 && c.arg(0) === 3) c.mem.zero(c.arg(1), 16); // EVENT_ACTIVITY_CTRL_CREATE_ID
	c.ret(ERROR_SUCCESS);
});
def(ADV, 'GetTraceLoggerHandle', 1, (c) => {
	c.mem.setLastError(ERROR_INVALID_HANDLE);
	c.ret64(0xffff_ffff_ffff_ffffn);
});
def(ADV, ['GetTraceEnableFlags', 'GetTraceEnableLevel'], 2, (c) => c.ret(0));
def(ADV, 'TraceEvent', 3, (c) => c.ret(ERROR_INVALID_HANDLE));
def(ADV, aw('StartTrace'), 3, (c) => c.ret(ERROR_ACCESS_DENIED));
def(ADV, aw('StopTrace'), 4, (c) => c.ret(ERROR_WMI_INSTANCE_NOT_FOUND));
def(ADV, 'EnableTraceEx', 12, (c) => c.ret(ERROR_ACCESS_DENIED));
def(ADV, 'WmiOpenBlock', 3, (c) => c.ret(ERROR_WMI_GUID_NOT_FOUND));
def(ADV, 'WmiCloseBlock', 1, (c) => c.ret(ERROR_SUCCESS));
def(ADV, aw('WmiQuerySingleInstance'), 4, (c) => c.ret(ERROR_WMI_INSTANCE_NOT_FOUND));
def(ADV, aw('WmiQueryAllData'), 3, (c) => c.ret(ERROR_WMI_GUID_NOT_FOUND));

// ---------------------------------------------------------------------------
// service processes: a program started from Explorer has no service controller connection

def(ADV, aw('StartServiceCtrlDispatcher'), 1, (c) => c.fail(ERROR_FAILED_SERVICE_CONTROLLER_CONNECT));
def(ADV, aw('RegisterServiceCtrlHandler'), 2, (c) => c.ret(0x6a61_0001));
def(ADV, aw('RegisterServiceCtrlHandlerEx'), 3, (c) => c.ret(0x6a61_0001));
def(ADV, 'SetServiceStatus', 2, (c) => (c.arg(0) === 0 ? c.fail(ERROR_INVALID_HANDLE) : c.ok()));
def(ADV, 'LockServiceDatabase', 1, (c) => c.ret(c.arg(0) !== 0 ? 0x6a62_0001 : 0));
def(ADV, 'UnlockServiceDatabase', 1, (c) => c.ok());

// ---------------------------------------------------------------------------
// LSA, EFS, Safer and the rest

def(ADV, 'LsaNtStatusToWinError', 1, (c) => c.ret(c.arg(0) === 0 ? 0 : 317)); // ERROR_MR_MID_NOT_FOUND
// EFS needs an NTFS volume with keys; FileEncryptionStatus reports FILE_SYSTEM_NOT_SUPPORT
def(ADV, aw('EncryptFile'), 1, (c) => c.fail(ERROR_NOT_SUPPORTED));
def(ADV, aw('DecryptFile'), 2, (c) => c.fail(ERROR_NOT_SUPPORTED));
def(ADV, aw('FileEncryptionStatus'), 2, (c) => {
	if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), 6);
	c.ok();
});
def(ADV, aw('DuplicateEncryptionInfoFile'), 5, (c) => c.ret(ERROR_NOT_SUPPORTED));
def(ADV, 'SaferiIsExecutableFileType', 2, (c) =>
	c.ret(/\.(exe|com|bat|cmd|pif|scr|cpl|msi|vbs|js|lnk)$/i.test(c.argStr(0, true)) ? 1 : 0)
);
def(ADV, 'SaferIdentifyLevel', 4, (c) => c.fail(ERROR_NOT_SUPPORTED));
def(ADV, 'SaferCreateLevel', 5, (c) => c.fail(ERROR_NOT_SUPPORTED));
def(ADV, 'SaferCloseLevel', 1, (c) => c.ok());
def(ADV, 'SaferGetPolicyInformation', 6, (c) => c.fail(ERROR_NOT_SUPPORTED));
def(ADV, 'SaferGetLevelInformation', 5, (c) => c.fail(ERROR_NOT_SUPPORTED));
def(ADV, 'SaferComputeTokenFromLevel', 5, (c) => c.fail(ERROR_NOT_SUPPORTED));
def(ADV, 'SaferRecordEventLogEntry', 3, (c) => c.ok());
def(ADV, 'CreateProcessAsUserW', 11, async (c) => {
	const args: number[] = [];
	for (let i = 1; i < 11; i++) args.push(c.arg(i));
	c.ret(await c.callHle('kernel32.dll', 'CreateProcessW', args));
});
def(ADV, 'CreateProcessAsUserA', 11, async (c) => {
	const args: number[] = [];
	for (let i = 1; i < 11; i++) args.push(c.arg(i));
	c.ret(await c.callHle('kernel32.dll', 'CreateProcessA', args));
});
def(ADV, 'CreateProcessWithLogonW', 11, (c) => c.fail(ERROR_ACCESS_DENIED));
def(ADV, 'OpenThreadWaitChainSession', 2, (c) => c.ret(0x6a64_0001));
def(ADV, 'CloseThreadWaitChainSession', 1, (c) => c.ret(0));
def(ADV, 'GetThreadWaitChain', 7, (c) => c.fail(ERROR_NOT_SUPPORTED));
def(ADV, 'InstallApplication', 1, (c) => c.ret(ERROR_FILE_NOT_FOUND));
def(ADV, 'GetManagedApplications', 5, (c) => {
	if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), 0);
	if (c.arg(4) !== 0) c.mem.writeU32(c.arg(4), 0);
	c.ret(ERROR_SUCCESS);
});
def(ADV, 'GetLocalManagedApplicationData', 3, (c) => c.ret(0));

// GetEffectiveRightsFromAclW(pacl, pTrustee, pAccessRights)
def(ADV, 'GetEffectiveRightsFromAclW', 3, (c) => {
	const [pacl, pTrustee, pRights] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pTrustee === 0 || pRights === 0) return c.ret(ERROR_INVALID_PARAMETER);
	if (pacl === 0) {
		c.mem.writeU32(pRights, 0x001f_01ff); // NULL DACL grants full access
		return c.ret(ERROR_SUCCESS);
	}
	const aceCount = c.mem.readU16(pacl + 4);
	let off = pacl + 8;
	let allowed = 0;
	let denied = 0;
	for (let i = 0; i < aceCount; i++) {
		const aceType = c.mem.readU8(off);
		const aceSize = c.mem.readU16(off + 2);
		if (aceSize < 8) break;
		const mask = c.mem.readU32(off + 4);
		if (aceType === 0) allowed = (allowed | mask) >>> 0; // ACCESS_ALLOWED_ACE_TYPE
		else if (aceType === 1) denied = (denied | mask) >>> 0; // ACCESS_DENIED_ACE_TYPE
		off += aceSize;
	}
	c.mem.writeU32(pRights, (allowed & ~denied) >>> 0);
	c.ret(ERROR_SUCCESS);
});
