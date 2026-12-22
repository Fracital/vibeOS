// mpr, netapi32, iphlpapi and secur32 exports that no other handler takes: network drive
// connections (no SMB server is reachable through the relay), the share information of the
// local admin shares NetShareEnum lists, NetBIOS adapter status over the one adapter
// GetAdaptersInfo reports, GetIfEntry2 for that adapter and the loopback interface, and the
// server side and message protection of the SSPI contexts InitializeSecurityContext creates.

import { CoverageCall, def } from './apiCoverageCore';

const MPR = 'mpr.dll';
const NETAPI = 'netapi32.dll';
const IPH = 'iphlpapi.dll';
const SEC = 'secur32.dll';
const K32 = 'kernel32.dll';

const ERROR_FILE_NOT_FOUND = 2;
const ERROR_BAD_NETPATH = 53;
const ERROR_BAD_NET_NAME = 67;
const ERROR_ALREADY_ASSIGNED = 85;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_INVALID_LEVEL = 124;
const ERROR_INVALID_ADDRESS = 487;
const ERROR_BAD_DEVICE = 1200;
const NERR_NetNameNotFound = 2310;

const free = (c: CoverageCall, ...ptrs: number[]): void => {
	for (const p of ptrs) if (p !== 0) c.mem.heapFree(p);
};

async function computerName(c: CoverageCall): Promise<string> {
	const buf = c.scratch(64);
	const len = c.scratch(4);
	c.mem.writeU32(len, 32);
	await c.callHle(K32, 'GetComputerNameA', [buf, len]);
	const name = c.mem.readCString(buf, 32);
	free(c, buf, len);
	return name || 'VIBEOS';
}

// ---------------------------------------------------------------------------
// mpr: NETRESOURCE { dwScope, dwType, dwDisplayType, dwUsage, lpLocalName, lpRemoteName,
// lpComment, lpProvider }. A well-formed request for a free local name ends in
// ERROR_BAD_NETPATH: no SMB server answers behind the relay

async function addConnection(c: CoverageCall, type: number, local: string, remote: string): Promise<number> {
	if (type > 2) return ERROR_INVALID_PARAMETER; // RESOURCETYPE_ANY, DISK, PRINT
	if (!/^\\\\[^\\]+\\[^\\]+/.test(remote)) return ERROR_BAD_NET_NAME;
	if (local) {
		const drive = /^([a-zA-Z]):$/.exec(local);
		const port = /^(LPT|COM)[1-9]:?$/i.test(local);
		if (type === 2 ? !port : !drive) return ERROR_BAD_DEVICE;
		if (drive) {
			const mask = await c.callHle(K32, 'GetLogicalDrives', []);
			if (mask & (1 << (drive[1].toUpperCase().charCodeAt(0) - 65))) return ERROR_ALREADY_ASSIGNED;
		}
	}
	return ERROR_BAD_NETPATH;
}

const fromNetResource = (c: CoverageCall, nr: number, wide: boolean): Promise<number> | number => {
	if (nr === 0) return ERROR_INVALID_ADDRESS;
	const str = (p: number): string => (p !== 0 ? c.str(p, wide) : '');
	return addConnection(c, c.mem.readU32(nr + 4), str(c.mem.readU32(nr + 16)), str(c.mem.readU32(nr + 20)));
};

// WNetAddConnection2(lpNetResource, lpPassword, lpUserName, dwFlags)
def(MPR, ['WNetAddConnection2A', 'WNetAddConnection2W'], 4, async (c) => c.ret(await fromNetResource(c, c.arg(0), c.wide)));
// WNetAddConnection3(hwndOwner, lpNetResource, lpPassword, lpUserName, dwFlags)
def(MPR, ['WNetAddConnection3A', 'WNetAddConnection3W'], 5, async (c) => c.ret(await fromNetResource(c, c.arg(1), c.wide)));
// WNetAddConnection(lpRemoteName, lpPassword, lpLocalName)
def(MPR, ['WNetAddConnectionA', 'WNetAddConnectionW'], 3, async (c) => c.ret(await addConnection(c, 1, c.argStr(2), c.argStr(0))));
// WNetUseConnection(hwndOwner, lpNetResource, lpPassword, lpUserID, dwFlags, lpAccessName,
// lpBufferSize, lpResult): the outputs are only written on success
def(MPR, ['WNetUseConnectionA', 'WNetUseConnectionW'], 8, async (c) => c.ret(await fromNetResource(c, c.arg(1), c.wide)));

// WNetDisconnectDialog(hwnd, dwType): disk only; with no network drive connected the dialog
// only reports that there is nothing to disconnect, with netplwiz.dll's strings
def(MPR, 'WNetDisconnectDialog', 2, async (c) => {
	if (c.arg(1) !== 1) return c.ret(ERROR_INVALID_PARAMETER); // RESOURCETYPE_DISK
	let title = 'Disconnect Network Drive';
	let text = 'You have no network drives to disconnect.';
	const dll = c.allocStr('netplwiz.dll', true);
	const mod = await c.callHle(K32, 'LoadLibraryExW', [dll, 0, 2]); // LOAD_LIBRARY_AS_DATAFILE
	if (mod !== 0) {
		const buf = c.scratch(512);
		if ((await c.callHle('user32.dll', 'LoadStringW', [mod, 13000, buf, 256])) > 0) title = c.mem.readWString(buf, 256);
		if ((await c.callHle('user32.dll', 'LoadStringW', [mod, 13003, buf, 256])) > 0) text = c.mem.readWString(buf, 256);
		free(c, buf);
		await c.callHle(K32, 'FreeLibrary', [mod]);
	}
	const t = c.allocStr(text, true);
	const cap = c.allocStr(title, true);
	await c.callHle('user32.dll', 'MessageBoxW', [c.arg(0), t, cap, 0x40]); // MB_ICONINFORMATION | MB_OK
	free(c, dll, t, cap);
	c.ret(0);
});

// the extended error a provider reported with WNetSetLastError, per thread
const lastErrors = new WeakMap<object, Map<number, { code: number; text: string; provider: string }>>();
const errorsOf = (c: CoverageCall): Map<number, { code: number; text: string; provider: string }> => {
	let m = lastErrors.get(c.mem);
	if (!m) lastErrors.set(c.mem, (m = new Map()));
	return m;
};

// WNetSetLastError(err, lpError, lpProviders)
def(MPR, ['WNetSetLastErrorA', 'WNetSetLastErrorW'], 3, async (c) => {
	const tid = await c.callHle(K32, 'GetCurrentThreadId', []);
	errorsOf(c).set(tid, { code: c.arg(0), text: c.argStr(1), provider: c.argStr(2) });
	c.ret(0);
});
// WNetGetLastError(lpError, lpErrorBuf, nErrorBufSize, lpNameBuf, nNameBufSize)
def(MPR, ['WNetGetLastErrorA', 'WNetGetLastErrorW'], 5, async (c) => {
	const [errP, buf, bufLen, name, nameLen] = [0, 1, 2, 3, 4].map((i) => c.arg(i));
	if (errP === 0 || (buf === 0 && bufLen !== 0) || (name === 0 && nameLen !== 0)) return c.ret(ERROR_INVALID_ADDRESS);
	const e = errorsOf(c).get(await c.callHle(K32, 'GetCurrentThreadId', [])) ?? { code: 0, text: '', provider: '' };
	c.mem.writeU32(errP, e.code);
	c.putStr(buf, e.text, bufLen);
	c.putStr(name, e.provider, nameLen);
	c.ret(0);
});

// ---------------------------------------------------------------------------
// netapi32 shares: the admin shares NetShareEnum reports, with remarks NetShareSetInfo changes

interface Share {
	name: string;
	type: number;
	remark: string;
	path: string;
	maxUses: number;
	flags: number;
}
const shareTables = new WeakMap<object, Share[]>();
const sharesOf = (c: CoverageCall): Share[] => {
	let s = shareTables.get(c.mem);
	if (!s) {
		s = [
			{ name: 'IPC$', type: 0x8000_0003, remark: 'Remote IPC', path: '', maxUses: 0xffff_ffff, flags: 0 },
			{ name: 'C$', type: 0x8000_0000, remark: 'Default share', path: 'C:\\', maxUses: 0xffff_ffff, flags: 0 },
		];
		shareTables.set(c.mem, s);
	}
	return s;
};

async function localServer(c: CoverageCall, p: number): Promise<boolean> {
	if (p === 0) return true;
	const s = c.str(p, true).replace(/^\\\\/, '').toLowerCase();
	return s === '' || s === (await computerName(c)).toLowerCase() || s === 'localhost' || s === '127.0.0.1';
}

// NetShareGetInfo(servername, netname, level, bufptr): levels 0, 1, 2, 501, 502, 1005 in one
// NetApiBufferFree block
def(NETAPI, 'NetShareGetInfo', 4, async (c) => {
	const [srv, nameP, level, out] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (nameP === 0 || out === 0) return c.ret(ERROR_INVALID_PARAMETER);
	if (!(await localServer(c, srv))) return c.ret(ERROR_BAD_NETPATH);
	const fixed: Record<number, number> = { 0: 4, 1: 12, 2: 32, 501: 16, 502: 40, 1005: 4 };
	if (fixed[level] === undefined) return c.ret(ERROR_INVALID_LEVEL);
	const name = c.str(nameP, true).toLowerCase();
	const sh = sharesOf(c).find((s) => s.name.toLowerCase() === name);
	if (!sh) return c.ret(NERR_NetNameNotFound);
	const strs = level === 1005 ? [] : level === 0 ? [sh.name] : level === 1 || level === 501 ? [sh.name, sh.remark] : [sh.name, sh.remark, sh.path, ''];
	const size = fixed[level] + strs.reduce((n, s) => n + (s.length + 1) * 2, 0);
	const block = c.mem.heapAlloc(size, true);
	let p = block + fixed[level];
	const put = (s: string): number => {
		const at = p;
		c.mem.writeWString(p, s, s.length + 1);
		p += (s.length + 1) * 2;
		return at;
	};
	const m = c.mem;
	if (level === 1005) m.writeU32(block, sh.flags);
	else {
		m.writeU32(block, put(sh.name));
		if (level !== 0) {
			m.writeU32(block + 4, sh.type);
			m.writeU32(block + 8, put(sh.remark));
		}
		if (level === 501) m.writeU32(block + 12, sh.flags);
		if (level === 2 || level === 502) {
			m.writeU32(block + 12, 0); // shi2_permissions (share level security only)
			m.writeU32(block + 16, sh.maxUses);
			m.writeU32(block + 20, 0); // current uses
			m.writeU32(block + 24, put(sh.path));
			m.writeU32(block + 28, put(''));
		}
	}
	m.writeU32(out, block);
	c.ret(0);
});

// NetShareSetInfo(servername, netname, level, buf, parm_err): 1 and 1004 set the remark, 2 and
// 502 also max_uses, 1005 the flags, 1006 max_uses
def(NETAPI, 'NetShareSetInfo', 5, async (c) => {
	const [srv, nameP, level, buf, perr] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (nameP === 0 || buf === 0) return c.ret(ERROR_INVALID_PARAMETER);
	if (!(await localServer(c, srv))) return c.ret(ERROR_BAD_NETPATH);
	if (![1, 2, 502, 1004, 1005, 1006, 1501].includes(level)) return c.ret(ERROR_INVALID_LEVEL);
	const name = c.str(nameP, true).toLowerCase();
	const sh = sharesOf(c).find((s) => s.name.toLowerCase() === name);
	if (!sh) return c.ret(NERR_NetNameNotFound);
	const m = c.mem;
	const remark = (p: number): string => (p !== 0 ? m.readWString(p, 256) : sh.remark);
	if (level === 1 || level === 2 || level === 502) sh.remark = remark(m.readU32(buf + 8));
	if (level === 2 || level === 502) sh.maxUses = m.readU32(buf + 16);
	if (level === 1004) sh.remark = remark(m.readU32(buf));
	if (level === 1005) sh.flags = m.readU32(buf);
	if (level === 1006) sh.maxUses = m.readU32(buf);
	if (perr !== 0) m.writeU32(perr, 0);
	c.ret(0);
});

// ---------------------------------------------------------------------------
// Netbios(PNCB): NCB { command, retcode, lsn, num, buffer, length (WORD), callname[16],
// name[16], rto, sto, post, lana_num, cmd_cplt, reserve[10], event } on LANA 0, the adapter
// GetAdaptersInfo reports. No NetBIOS peer is reachable, so session calls get no answer

const NCB = {
	CALL: 0x10, LISTEN: 0x11, HANGUP: 0x12, SEND: 0x14, RECV: 0x15, ADDNAME: 0x30, DELNAME: 0x31, RESET: 0x32,
	ASTAT: 0x33, ADDGRNAME: 0x36, ENUM: 0x37, FINDNAME: 0x78, CANCEL: 0x35, ASYNCH: 0x80,
};
const NRC_GOODRET = 0;
const NRC_BUFLEN = 0x01;
const NRC_ILLCMD = 0x03;
const NRC_CMDTMO = 0x05;
const NRC_NOCALL = 0x14;
const NRC_DUPNAME = 0x0d;
const NRC_NOWILD = 0x15;
const NRC_BRIDGE = 0x23;
const NRC_ENVNOTDEF = 0x34;

interface NetbiosState {
	reset: boolean;
	names: Array<{ name: Uint8Array; group: boolean }>;
}
const nbStates = new WeakMap<object, NetbiosState>();

async function adapterMac(c: CoverageCall): Promise<Uint8Array> {
	const buf = c.scratch(640);
	const len = c.scratch(4);
	c.mem.writeU32(len, 640);
	const r = await c.callHle(IPH, 'GetAdaptersInfo', [buf, len]);
	const mac = r === 0 ? c.mem.readBytes(buf + 0x194, 6).slice() : new Uint8Array(6);
	free(c, buf, len);
	return mac;
}

const nbName = (s: string, suffix: number): Uint8Array => {
	const b = new Uint8Array(16).fill(0x20);
	for (let i = 0; i < Math.min(15, s.length); i++) b[i] = s.toUpperCase().charCodeAt(i) & 0xff;
	b[15] = suffix;
	return b;
};

async function netbiosRun(c: CoverageCall, ncb: number, cmd: number): Promise<number> {
	const m = c.mem;
	const lana = m.readU8(ncb + 48);
	let st = nbStates.get(m);
	if (!st) nbStates.set(m, (st = { reset: false, names: [] }));
	if (cmd === NCB.ENUM) {
		// LANA_ENUM { length, lana[MAX_LANA + 1] }
		const buf = m.readU32(ncb + 4);
		if (buf === 0 || m.readU16(ncb + 8) < 2) return NRC_BUFLEN;
		m.writeU8(buf, 1);
		m.writeU8(buf + 1, 0);
		m.writeU16(ncb + 8, 2);
		return NRC_GOODRET;
	}
	if (lana !== 0) return NRC_BRIDGE;
	if (cmd === NCB.RESET) {
		const comp = await computerName(c);
		st.reset = true;
		st.names = [{ name: nbName(comp, 0x00), group: false }];
		return NRC_GOODRET;
	}
	if (!st.reset) return NRC_ENVNOTDEF;
	const nameAt = (off: number): Uint8Array => m.readBytes(ncb + off, 16).slice();
	const same = (a: Uint8Array, b: Uint8Array): boolean => a.every((x, i) => x === b[i]);
	switch (cmd) {
		case NCB.ASTAT: {
			const buf = m.readU32(ncb + 4);
			const len = m.readU16(ncb + 8);
			const call = nameAt(10);
			const local = call[0] === 0x2a || st.names.some((n) => same(n.name, call));
			if (!local) return NRC_CMDTMO;
			// ADAPTER_STATUS (60 bytes) and the NAME_BUFFER entries (18 bytes each)
			const need = 60 + st.names.length * 18;
			const out = new Uint8Array(need);
			const dv = new DataView(out.buffer);
			out.set(await adapterMac(c), 0);
			out[6] = 3; // rev_major
			out[8] = 0xfe; // adapter_type: Ethernet
			dv.setUint16(10, 0xffff, true); // duration
			dv.setUint16(40, 255, true); // free_ncbs
			dv.setUint16(42, 255, true);
			dv.setUint16(44, 255, true);
			dv.setUint16(48, 1464, true); // max_dgram_size
			dv.setUint16(52, 255, true); // max_cfg_sess
			dv.setUint16(54, 255, true);
			dv.setUint16(56, 1460, true); // max_sess_pkt_size
			dv.setUint16(58, st.names.length, true);
			st.names.forEach((n, i) => {
				out.set(n.name, 60 + i * 18);
				out[60 + i * 18 + 16] = i + 1;
				out[60 + i * 18 + 17] = 0x04 | (n.group ? 0x80 : 0); // REGISTERED, GROUP_NAME
			});
			if (buf === 0) return NRC_BUFLEN;
			m.writeBytes(buf, out.subarray(0, Math.min(len, need)));
			m.writeU16(ncb + 8, Math.min(len, need));
			return len < need ? 0x06 : NRC_GOODRET; // NRC_INCOMP
		}
		case NCB.ADDNAME:
		case NCB.ADDGRNAME: {
			const n = nameAt(26);
			if (n[0] === 0x2a) return NRC_NOWILD;
			const at = st.names.findIndex((x) => same(x.name, n));
			if (at >= 0) {
				if (cmd === NCB.ADDNAME || !st.names[at].group) return NRC_DUPNAME;
				m.writeU8(ncb + 3, at + 1);
				return NRC_GOODRET;
			}
			st.names.push({ name: n, group: cmd === NCB.ADDGRNAME });
			m.writeU8(ncb + 3, st.names.length);
			return NRC_GOODRET;
		}
		case NCB.DELNAME: {
			const n = nameAt(26);
			const at = st.names.findIndex((x) => same(x.name, n));
			if (at < 0) return NRC_NOWILD;
			st.names.splice(at, 1);
			return NRC_GOODRET;
		}
		case NCB.CALL:
			return NRC_NOCALL;
		case NCB.FINDNAME:
		case NCB.LISTEN:
			return NRC_CMDTMO;
		case NCB.HANGUP:
		case NCB.SEND:
		case NCB.RECV:
			return 0x18; // NRC_SNUMOUT: no such session
		case NCB.CANCEL:
			return 0x24; // NRC_CANOCCR
		default:
			return NRC_ILLCMD;
	}
}

def(NETAPI, 'Netbios', 1, async (c) => {
	const ncb = c.arg(0);
	if (ncb === 0) return c.ret(NRC_BUFLEN);
	const raw = c.mem.readU8(ncb);
	const rc = await netbiosRun(c, ncb, raw & ~NCB.ASYNCH);
	c.mem.writeU8(ncb + 1, rc);
	c.mem.writeU8(ncb + 49, rc); // ncb_cmd_cplt
	if (raw & NCB.ASYNCH) {
		const ev = c.mem.readU32(ncb + 60);
		const post = c.mem.readU32(ncb + 44);
		if (ev !== 0) await c.callHle(K32, 'SetEvent', [ev]);
		if (post !== 0) await c.callGuest(post, [ncb], true);
		return c.ret(NRC_GOODRET);
	}
	c.ret(rc);
});

// ---------------------------------------------------------------------------
// GetIfEntry2(PMIB_IF_ROW2): the adapters GetIfTable reports, found by LUID or interface index,
// and the software loopback interface (LUID type 24, index 2)

const MIB_IF_ROW2_SIZE = 1352;
const LOOPBACK_LUID = 24n << 48n;
const LOOPBACK_INDEX = 2;

interface IfInfo {
	luid: bigint;
	index: number;
	type: number;
	alias: string;
	desc: string;
	mac: Uint8Array;
	mtu: number;
	speed: bigint;
}

// the interfaces of GetIfTable (MIB_IFROW: wszName[256], dwIndex 512, dwType 516, dwMtu 520,
// dwSpeed 524, dwPhysAddrLen 528, bPhysAddr 532, dwDescrLen 600, bDescr 604), plus the loopback
async function interfaces(c: CoverageCall): Promise<IfInfo[]> {
	const out: IfInfo[] = [];
	const len = c.scratch(4);
	c.mem.writeU32(len, 0);
	await c.callHle(IPH, 'GetIfTable', [0, len, 0]);
	const size = c.mem.readU32(len);
	if (size >= 4 && size < 0x10_0000) {
		const buf = c.scratch(size);
		if ((await c.callHle(IPH, 'GetIfTable', [buf, len, 0])) === 0) {
			const n = Math.min(c.mem.readU32(buf), 32);
			for (let i = 0; i < n; i++) {
				const r = buf + 4 + i * 860;
				const index = c.mem.readU32(r + 512);
				const type = c.mem.readU32(r + 516);
				const dl = Math.min(c.mem.readU32(r + 600), 256);
				out.push({
					luid: (BigInt(type) << 48n) | (BigInt(index & 0xff_ffff) << 24n),
					index,
					type,
					alias: type === 24 ? 'Loopback Pseudo-Interface 1' : `Local Area Connection${i > 0 ? ` ${i + 1}` : ''}`,
					desc: c.mem.readCString(r + 604, dl).replace(/\0+$/, ''),
					mac: c.mem.readBytes(r + 532, Math.min(8, c.mem.readU32(r + 528))).slice(),
					mtu: c.mem.readU32(r + 520),
					speed: BigInt(c.mem.readU32(r + 524)),
				});
			}
		}
		free(c, buf);
	}
	free(c, len);
	if (!out.some((i) => i.type === 24)) {
		out.push({ luid: LOOPBACK_LUID, index: LOOPBACK_INDEX, type: 24, alias: 'Loopback Pseudo-Interface 1', desc: 'Software Loopback Interface 1', mac: new Uint8Array(0), mtu: 0xffff_ffff, speed: 1_073_741_824n });
	}
	return out;
}

function writeIfRow2(c: CoverageCall, row: number, i: IfInfo): void {
	const m = c.mem;
	m.zero(row, MIB_IF_ROW2_SIZE);
	m.writeU64(row, i.luid);
	m.writeU32(row + 8, i.index);
	c.putStr(row + 28, i.alias, 257, true);
	c.putStr(row + 542, i.desc, 257, true);
	m.writeU32(row + 1056, i.mac.length);
	m.writeBytes(row + 1060, i.mac);
	m.writeBytes(row + 1092, i.mac);
	m.writeU32(row + 1124, i.mtu);
	m.writeU32(row + 1128, i.type);
	const loop = i.type === 24;
	m.writeU32(row + 1136, loop ? 0xffff_ffff : 0); // NdisMedium802_3, or none for the loopback
	m.writeU32(row + 1140, loop ? 0 : 14); // NdisPhysicalMedium802_3
	m.writeU32(row + 1144, loop ? 1 : 2); // NET_IF_ACCESS_LOOPBACK or BROADCAST
	m.writeU32(row + 1148, 0); // NET_IF_DIRECTION_SENDRECEIVE
	m.writeU8(row + 1152, loop ? 0 : 0x05); // HardwareInterface | ConnectorPresent
	m.writeU32(row + 1156, 1); // IfOperStatusUp
	m.writeU32(row + 1160, 1); // NET_IF_ADMIN_STATUS_UP
	m.writeU32(row + 1164, 1); // MediaConnectStateConnected
	m.writeU32(row + 1184, 1); // NET_IF_CONNECTION_DEDICATED
	m.writeU64(row + 1192, i.speed);
	m.writeU64(row + 1200, i.speed);
}

def(IPH, 'GetIfEntry2', 1, async (c) => {
	const row = c.arg(0);
	if (row === 0) return c.ret(ERROR_INVALID_PARAMETER);
	const luid = c.mem.readU64(row);
	const index = c.mem.readU32(row + 8);
	if (luid === 0n && index === 0) return c.ret(ERROR_INVALID_PARAMETER);
	const hit = (await interfaces(c)).find((i) => (luid !== 0n ? i.luid === luid : i.index === index));
	if (!hit) return c.ret(ERROR_FILE_NOT_FOUND);
	writeIfRow2(c, row, hit);
	c.ret(0);
});

// GetIfTable2(PMIB_IF_TABLE2*): { NumEntries, pad, MIB_IF_ROW2[] }, freed by FreeMibTable
def(IPH, 'GetIfTable2', 1, async (c) => {
	if (c.arg(0) === 0) return c.ret(ERROR_INVALID_PARAMETER);
	const list = await interfaces(c);
	const t = c.mem.heapAlloc(8 + list.length * MIB_IF_ROW2_SIZE, true);
	c.mem.writeU32(t, list.length);
	list.forEach((i, n) => writeIfRow2(c, t + 8 + n * MIB_IF_ROW2_SIZE, i));
	c.mem.writeU32(c.arg(0), t);
	c.ret(0);
});
def(IPH, 'FreeMibTable', 1, (c) => {
	if (c.arg(0) !== 0) c.mem.heapFree(c.arg(0));
	c.ret(0);
});

def(IPH, 'ConvertInterfaceIndexToLuid', 2, async (c) => {
	const [index, pLuid] = [c.arg(0), c.arg(1)];
	if (pLuid === 0) return c.ret(ERROR_INVALID_PARAMETER);
	const hit = (await interfaces(c)).find((i) => i.index === index);
	if (!hit) return c.ret(ERROR_FILE_NOT_FOUND);
	c.mem.writeU64(pLuid, hit.luid);
	c.ret(0);
});

def(IPH, 'ConvertInterfaceLuidToIndex', 2, async (c) => {
	const [pLuid, pIndex] = [c.arg(0), c.arg(1)];
	if (pLuid === 0 || pIndex === 0) return c.ret(ERROR_INVALID_PARAMETER);
	const luid = c.mem.readU64(pLuid);
	const hit = (await interfaces(c)).find((i) => i.luid === luid);
	if (!hit) return c.ret(ERROR_FILE_NOT_FOUND);
	c.mem.writeU32(pIndex, hit.index);
	c.ret(0);
});

def(IPH, 'ConvertInterfaceLuidToGuid', 2, async (c) => {
	const [pLuid, pGuid] = [c.arg(0), c.arg(1)];
	if (pLuid === 0 || pGuid === 0) return c.ret(ERROR_INVALID_PARAMETER);
	const luid = c.mem.readU64(pLuid);
	if (luid === 0n) return c.ret(ERROR_INVALID_PARAMETER);
	const lo = Number(luid & 0xffff_ffffn) >>> 0;
	const hi = Number((luid >> 32n) & 0xffff_ffffn) >>> 0;
	c.mem.writeU32(pGuid + 0, lo);
	c.mem.writeU16(pGuid + 4, hi & 0xffff);
	c.mem.writeU16(pGuid + 6, 0x4000 | ((hi >>> 16) & 0x0fff));
	c.mem.writeU8(pGuid + 8, 0x80 | (lo & 0x3f));
	c.mem.writeU8(pGuid + 9, (lo >>> 8) & 0xff);
	c.mem.writeU8(pGuid + 10, 0x56);
	c.mem.writeU8(pGuid + 11, 0x49);
	c.mem.writeU8(pGuid + 12, 0x42);
	c.mem.writeU8(pGuid + 13, 0x45);
	c.mem.writeU8(pGuid + 14, 0x4f);
	c.mem.writeU8(pGuid + 15, 0x53);
	c.ret(0);
});

// ---------------------------------------------------------------------------
// secur32: AcceptSecurityContext completes at once, as InitializeSecurityContext does, so no
// token crosses and no session key is negotiated. Sealing and signatures therefore protect
// integrity only: the NTLM signature layout (version 1, pad, CRC32 of the data, sequence number)
// over plaintext, checked and sequenced on the receiving side

const SEC_E_OK = 0;
const SEC_E_INVALID_HANDLE = 0x8009_0301;
const SEC_E_UNSUPPORTED_FUNCTION = 0x8009_0302;
const SEC_E_INVALID_TOKEN = 0x8009_0308;
const SEC_E_MESSAGE_ALTERED = 0x8009_030f;
const SEC_E_OUT_OF_SEQUENCE = 0x8009_0310;
const SEC_E_BUFFER_TOO_SMALL = 0x8009_0321;
const SECBUFFER_DATA = 1;
const SECBUFFER_TOKEN = 2;

interface SecContext {
	attrs: number;
	sendSeq: number;
	recvSeq: number;
	created: number;
}
const contexts = new WeakMap<object, Map<number, SecContext>>();
let nextContext = 0x5300_0100;

function contextOf(c: CoverageCall, ph: number, create = true): SecContext | null {
	if (ph === 0) return null;
	const h = c.mem.readU32(ph);
	if (h === 0 && c.mem.readU32(ph + 4) === 0) return null;
	let map = contexts.get(c.mem);
	if (!map) contexts.set(c.mem, (map = new Map()));
	let ctx = map.get(h);
	// a context InitializeSecurityContext made is met here first
	if (!ctx && create) map.set(h, (ctx = { attrs: 0, sendSeq: 0, recvSeq: 0, created: Date.now() }));
	return ctx ?? null;
}

// AcceptSecurityContext(phCredential, phContext, pInput, fContextReq, TargetDataRep, phNewContext,
// pOutput, pfContextAttr, ptsExpiry)
def(SEC, 'AcceptSecurityContext', 9, (c) => {
	const [cred, ph, , req, , phNew, out, attrP, expP] = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => c.arg(i));
	if (cred === 0 && ph === 0) return c.ret(SEC_E_INVALID_HANDLE);
	if (ph === 0 && phNew === 0) return c.ret(SEC_E_INVALID_HANDLE);
	let ctx = ph !== 0 ? contextOf(c, ph) : null;
	if (!ctx) {
		const h = nextContext;
		nextContext += 4;
		let map = contexts.get(c.mem);
		if (!map) contexts.set(c.mem, (map = new Map()));
		ctx = { attrs: 0, sendSeq: 0, recvSeq: 0, created: Date.now() };
		map.set(h, ctx);
		c.mem.writeU32(phNew, h);
		c.mem.writeU32(phNew + 4, 0x0003_0000);
	} else if (phNew !== 0 && phNew !== ph) {
		c.mem.writeU32(phNew, c.mem.readU32(ph));
		c.mem.writeU32(phNew + 4, c.mem.readU32(ph + 4));
	}
	// ASC_RET_* share the bit positions of the requested ASC_REQ_* flags
	ctx.attrs = req & 0x003f_ffff;
	if (out !== 0) {
		const n = c.mem.readU32(out + 4);
		const bufs = c.mem.readU32(out + 8);
		for (let i = 0; i < n && i < 16; i++) if ((c.mem.readU32(bufs + i * 12 + 4) & 0xfff) === SECBUFFER_TOKEN) c.mem.writeU32(bufs + i * 12, 0);
	}
	if (attrP !== 0) c.mem.writeU32(attrP, ctx.attrs);
	if (expP !== 0) c.mem.writeU64(expP, 0x7fff_ffff_ffff_ffffn);
	c.ret(SEC_E_OK);
});

// QueryContextAttributes(phContext, ulAttribute, pBuffer)
def(SEC, ['QueryContextAttributesA', 'QueryContextAttributesW'], 3, async (c) => {
	const [ph, attr, buf] = [c.arg(0), c.arg(1), c.arg(2)];
	const ctx = contextOf(c, ph);
	if (!ctx) return c.ret(SEC_E_INVALID_HANDLE);
	if (buf === 0) return c.ret(0x8009_035d); // SEC_E_INVALID_PARAMETER
	const m = c.mem;
	const comp = await computerName(c);
	const userBuf = c.scratch(256);
	const userLen = c.scratch(4);
	m.writeU32(userLen, 128);
	await c.callHle(SEC, c.wide ? 'GetUserNameExW' : 'GetUserNameExA', [2, userBuf, userLen]); // NameSamCompatible
	const user = c.str(userBuf, c.wide, 128) || `${comp}\\User`;
	free(c, userBuf, userLen);
	switch (attr) {
		case 0: // SECPKG_ATTR_SIZES: the NTLM sizes
			m.writeU32(buf, 2888);
			m.writeU32(buf + 4, 16);
			m.writeU32(buf + 8, 0);
			m.writeU32(buf + 12, 16);
			return c.ret(SEC_E_OK);
		case 1: // SECPKG_ATTR_NAMES
			m.writeU32(buf, c.allocStr(user));
			return c.ret(SEC_E_OK);
		case 2: // SECPKG_ATTR_LIFESPAN
			c.writeFileTime(buf, ctx.created);
			m.writeU64(buf + 8, 0x7fff_ffff_ffff_ffffn);
			return c.ret(SEC_E_OK);
		case 6: // SECPKG_ATTR_AUTHORITY
			m.writeU32(buf, c.allocStr(comp));
			return c.ret(SEC_E_OK);
		case 9: {
			// SECPKG_ATTR_SESSION_KEY: never negotiated, so a fresh local key
			const key = m.heapAlloc(16, true);
			for (let i = 0; i < 16; i++) m.writeU8(key + i, Math.floor(Math.random() * 256));
			m.writeU32(buf, 16);
			m.writeU32(buf + 4, key);
			return c.ret(SEC_E_OK);
		}
		case 10: {
			// SECPKG_ATTR_PACKAGE_INFO
			const name = c.allocStr('NTLM');
			const r = await c.callHle(SEC, c.wide ? 'QuerySecurityPackageInfoW' : 'QuerySecurityPackageInfoA', [name, buf]);
			free(c, name);
			return c.ret(r);
		}
		case 13: // SECPKG_ATTR_NATIVE_NAMES
			m.writeU32(buf, c.allocStr(user));
			m.writeU32(buf + 4, c.allocStr(comp));
			return c.ret(SEC_E_OK);
		case 14: // SECPKG_ATTR_FLAGS
			m.writeU32(buf, ctx.attrs);
			return c.ret(SEC_E_OK);
		default:
			return c.ret(SEC_E_UNSUPPORTED_FUNCTION);
	}
});

const CRC_TABLE = (() => {
	const t = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let v = n;
		for (let k = 0; k < 8; k++) v = v & 1 ? 0xedb8_8320 ^ (v >>> 1) : v >>> 1;
		t[n] = v >>> 0;
	}
	return t;
})();

function crc32(parts: Uint8Array[]): number {
	let crc = 0xffff_ffff;
	for (const p of parts) for (let i = 0; i < p.length; i++) crc = CRC_TABLE[(crc ^ p[i]) & 0xff] ^ (crc >>> 8);
	return (crc ^ 0xffff_ffff) >>> 0;
}

// the DATA buffers and the first TOKEN buffer of a SecBufferDesc { ulVersion, cBuffers, pBuffers }
function messageParts(c: CoverageCall, desc: number): { data: Uint8Array[]; token: { ptr: number; len: number; at: number } | null } {
	const m = c.mem;
	const n = m.readU32(desc + 4);
	const bufs = m.readU32(desc + 8);
	const data: Uint8Array[] = [];
	let token: { ptr: number; len: number; at: number } | null = null;
	for (let i = 0; i < n && i < 32; i++) {
		const b = bufs + i * 12;
		const type = m.readU32(b + 4) & 0xfff;
		if (type === SECBUFFER_DATA) data.push(m.readBytes(m.readU32(b + 8), m.readU32(b)));
		else if (type === SECBUFFER_TOKEN && !token) token = { ptr: m.readU32(b + 8), len: m.readU32(b), at: b };
	}
	return { data, token };
}

const sign = (c: CoverageCall, ph: number, desc: number): number => {
	const ctx = contextOf(c, ph);
	if (!ctx) return SEC_E_INVALID_HANDLE;
	if (desc === 0) return SEC_E_INVALID_TOKEN;
	const { data, token } = messageParts(c, desc);
	if (!token) return SEC_E_INVALID_TOKEN;
	if (token.len < 16 || token.ptr === 0) return SEC_E_BUFFER_TOO_SMALL;
	const m = c.mem;
	m.writeU32(token.ptr, 1);
	m.writeU32(token.ptr + 4, 0);
	m.writeU32(token.ptr + 8, crc32(data));
	m.writeU32(token.ptr + 12, ctx.sendSeq++);
	m.writeU32(token.at, 16);
	return SEC_E_OK;
};

const verify = (c: CoverageCall, ph: number, desc: number, qopP: number): number => {
	const ctx = contextOf(c, ph);
	if (!ctx) return SEC_E_INVALID_HANDLE;
	if (desc === 0) return SEC_E_INVALID_TOKEN;
	const { data, token } = messageParts(c, desc);
	if (!token || token.len < 16 || token.ptr === 0) return SEC_E_INVALID_TOKEN;
	const m = c.mem;
	if (m.readU32(token.ptr) !== 1 || m.readU32(token.ptr + 8) !== crc32(data)) return SEC_E_MESSAGE_ALTERED;
	if (m.readU32(token.ptr + 12) !== ctx.recvSeq) return SEC_E_OUT_OF_SEQUENCE;
	ctx.recvSeq++;
	if (qopP !== 0) m.writeU32(qopP, 0);
	return SEC_E_OK;
};

// SealMessage/EncryptMessage(phContext, fQOP, pMessage, MessageSeqNo) and
// MakeSignature(phContext, fQOP, pMessage, MessageSeqNo)
def(SEC, ['SealMessage', 'EncryptMessage', 'MakeSignature'], 4, (c) => c.ret(sign(c, c.arg(0), c.arg(2))));
// UnsealMessage/DecryptMessage/VerifySignature(phContext, pMessage, MessageSeqNo, pfQOP)
def(SEC, ['UnsealMessage', 'DecryptMessage', 'VerifySignature'], 4, (c) => c.ret(verify(c, c.arg(0), c.arg(1), c.arg(3))));
