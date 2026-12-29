// wsock32.dll and ws2_32.dll exports that no other handler takes: the protocol database, the
// WSAAsyncGet* calls and their cancellation, WSADuplicateSocket, and the wsock32 ordinals of
// those. Lookups go through the Winsock of winNet.ts (gethostbyname, gethostbyaddr,
// getservbyname, getservbyport), so they resolve through the same relay names.

import { CoverageCall, def, defBoth, defForward } from './apiCoverageCore';

const WS2 = 'ws2_32.dll';
const WSOCK = 'wsock32.dll';
const BOTH = [WS2, WSOCK];

const SOCKET_ERROR = 0xffff_ffff;
const WSAEFAULT = 10014;
const WSAEINVAL = 10022;
const WSAENOTSOCK = 10038;
const WSAEALREADY = 10037;
const WSAENOBUFS = 10055;
const WSANO_DATA = 11004;

const setWsaError = (c: CoverageCall, err: number): Promise<number> => c.callHle(WS2, 'WSASetLastError', [err]);
const wsaError = (c: CoverageCall): Promise<number> => c.callHle(WS2, 'WSAGetLastError', []);

// the protocol file of a Windows installation (%SystemRoot%\system32\drivers\etc\protocol)
const PROTOCOLS: ReadonlyArray<readonly [string, number, string]> = [
	['ip', 0, 'IP'],
	['icmp', 1, 'ICMP'],
	['ggp', 3, 'GGP'],
	['tcp', 6, 'TCP'],
	['egp', 8, 'EGP'],
	['pup', 12, 'PUP'],
	['udp', 17, 'UDP'],
	['hmp', 20, 'HMP'],
	['xns-idp', 22, 'XNS-IDP'],
	['rdp', 27, 'RDP'],
	['rvd', 66, 'RVD'],
];

const protoByName = (name: string): (typeof PROTOCOLS)[number] | undefined => {
	const n = name.toLowerCase();
	return PROTOCOLS.find((p) => p[0] === n || p[2].toLowerCase() === n);
};

// ---------------------------------------------------------------------------
// hostent, servent and protoent packed into one block the way Winsock packs them: the struct,
// the NULL-terminated pointer arrays, the addresses, then the strings

interface HostEnt {
	name: string;
	aliases: string[];
	type: number;
	length: number;
	addrs: Uint8Array[];
}

function readHostent(c: CoverageCall, p: number): HostEnt {
	const m = c.mem;
	const list = (arr: number): number[] => {
		const out: number[] = [];
		for (let i = 0; arr !== 0 && i < 64; i++) {
			const e = m.readU32(arr + i * 4);
			if (e === 0) break;
			out.push(e);
		}
		return out;
	};
	const length = m.readU16(p + 10);
	return {
		name: m.readCString(m.readU32(p), 256),
		aliases: list(m.readU32(p + 4)).map((a) => m.readCString(a, 256)),
		type: m.readU16(p + 8),
		length,
		addrs: list(m.readU32(p + 12)).map((a) => m.readBytes(a, length).slice()),
	};
}

const hostentSize = (h: HostEnt): number =>
	16 + (h.aliases.length + 1) * 4 + (h.addrs.length + 1) * 4 + h.addrs.length * h.length + h.name.length + 1 + h.aliases.reduce((n, a) => n + a.length + 1, 0);

function packHostent(c: CoverageCall, buf: number, h: HostEnt): void {
	const m = c.mem;
	const aliasArr = buf + 16;
	const addrArr = aliasArr + (h.aliases.length + 1) * 4;
	let p = addrArr + (h.addrs.length + 1) * 4;
	h.addrs.forEach((a, i) => {
		m.writeBytes(p, a);
		m.writeU32(addrArr + i * 4, p);
		p += h.length;
	});
	m.writeU32(addrArr + h.addrs.length * 4, 0);
	const name = p;
	m.writeCString(p, h.name, h.name.length + 1);
	p += h.name.length + 1;
	h.aliases.forEach((a, i) => {
		m.writeCString(p, a, a.length + 1);
		m.writeU32(aliasArr + i * 4, p);
		p += a.length + 1;
	});
	m.writeU32(aliasArr + h.aliases.length * 4, 0);
	m.writeU32(buf, name);
	m.writeU32(buf + 4, aliasArr);
	m.writeU16(buf + 8, h.type);
	m.writeU16(buf + 10, h.length);
	m.writeU32(buf + 12, addrArr);
}

interface ServEnt {
	name: string;
	aliases: string[];
	port: number;
	proto: string;
}

function readServent(c: CoverageCall, p: number): ServEnt {
	const m = c.mem;
	const aliases: string[] = [];
	const arr = m.readU32(p + 4);
	for (let i = 0; arr !== 0 && i < 64; i++) {
		const a = m.readU32(arr + i * 4);
		if (a === 0) break;
		aliases.push(m.readCString(a, 256));
	}
	return { name: m.readCString(m.readU32(p), 256), aliases, port: m.readU16(p + 8), proto: m.readCString(m.readU32(p + 12), 64) };
}

const serventSize = (s: ServEnt): number => 16 + (s.aliases.length + 1) * 4 + s.name.length + 1 + s.proto.length + 1 + s.aliases.reduce((n, a) => n + a.length + 1, 0);

// struct servent (x86): s_name, s_aliases, s_port (network order), s_proto
function packServent(c: CoverageCall, buf: number, s: ServEnt): void {
	const m = c.mem;
	const arr = buf + 16;
	let p = arr + (s.aliases.length + 1) * 4;
	const put = (t: string): number => {
		const at = p;
		m.writeCString(p, t, t.length + 1);
		p += t.length + 1;
		return at;
	};
	m.writeU32(buf, put(s.name));
	s.aliases.forEach((a, i) => m.writeU32(arr + i * 4, put(a)));
	m.writeU32(arr + s.aliases.length * 4, 0);
	m.writeU32(buf + 4, arr);
	m.writeU16(buf + 8, s.port);
	m.writeU16(buf + 10, 0);
	m.writeU32(buf + 12, put(s.proto));
}

const protoentSize = (p: (typeof PROTOCOLS)[number]): number => 12 + 8 + p[0].length + 1 + p[2].length + 1;

// struct protoent (x86): p_name, p_aliases, p_proto (short)
function packProtoent(c: CoverageCall, buf: number, p: (typeof PROTOCOLS)[number]): void {
	const m = c.mem;
	const arr = buf + 12;
	const name = arr + 8;
	const alias = name + p[0].length + 1;
	m.writeCString(name, p[0], p[0].length + 1);
	m.writeCString(alias, p[2], p[2].length + 1);
	m.writeU32(arr, alias);
	m.writeU32(arr + 4, 0);
	m.writeU32(buf, name);
	m.writeU32(buf + 4, arr);
	m.writeU16(buf + 8, p[1]);
	m.writeU16(buf + 10, 0);
}

// ---------------------------------------------------------------------------
// getprotobyname / getprotobynumber: a per-process static protoent, as Winsock returns

const protoBufs = new WeakMap<object, number>();
function staticProtoent(c: CoverageCall, p: (typeof PROTOCOLS)[number]): number {
	let buf = protoBufs.get(c.mem) ?? 0;
	if (buf === 0) {
		buf = c.mem.heapAlloc(64, true);
		protoBufs.set(c.mem, buf);
	}
	packProtoent(c, buf, p);
	return buf;
}

const getProtoByName = async (c: CoverageCall): Promise<void> => {
	const p = c.arg(0) !== 0 ? protoByName(c.argStr(0, false)) : undefined;
	if (!p) {
		await setWsaError(c, WSANO_DATA);
		return c.ret(0);
	}
	c.ret(staticProtoent(c, p));
};
const getProtoByNumber = async (c: CoverageCall): Promise<void> => {
	const p = PROTOCOLS.find((e) => e[1] === c.argI(0));
	if (!p) {
		await setWsaError(c, WSANO_DATA);
		return c.ret(0);
	}
	c.ret(staticProtoent(c, p));
};
def(BOTH, ['getprotobyname', 'Ordinal#53'], 1, getProtoByName);
def(BOTH, ['getprotobynumber', 'Ordinal#54'], 1, getProtoByNumber);

// ---------------------------------------------------------------------------
// WSAAsyncGet*: the lookup runs at once, the caller's buffer is filled, and the reply is posted
// to the window as (wMsg, task handle, WSAMAKEASYNCREPLY(buflen, error)); until the window
// reads it, WSACancelAsyncRequest takes the message back out of the queue

interface AsyncTask {
	hwnd: number;
	msg: number;
}
const tasks = new WeakMap<object, { next: number; done: Map<number, AsyncTask> }>();
const taskState = (c: CoverageCall): { next: number; done: Map<number, AsyncTask> } => {
	let s = tasks.get(c.mem);
	if (!s) tasks.set(c.mem, (s = { next: 1, done: new Map() }));
	return s;
};

async function postAsync(
	c: CoverageCall,
	hwnd: number,
	msg: number,
	buf: number,
	buflen: number,
	result: { size: number; write: () => void } | { error: number }
): Promise<void> {
	if (buf === 0) {
		await setWsaError(c, WSAEFAULT);
		return c.ret(0);
	}
	const s = taskState(c);
	const handle = s.next++;
	if (s.next > 0xffff) s.next = 1;
	let lParam: number;
	if ('error' in result) lParam = (result.error & 0xffff) << 16;
	else if (result.size > buflen) lParam = ((WSAENOBUFS << 16) | (result.size & 0xffff)) >>> 0;
	else {
		result.write();
		lParam = result.size & 0xffff;
	}
	s.done.set(handle, { hwnd, msg });
	await c.callHle('user32.dll', 'PostMessageA', [hwnd, msg, handle, lParam >>> 0]);
	c.ret(handle);
}

// WSAAsyncGetHostByName(hWnd, wMsg, name, buf, buflen)
const asyncHostByName = async (c: CoverageCall): Promise<void> => {
	const [hwnd, msg, nameP, buf, buflen] = [0, 1, 2, 3, 4].map((i) => c.arg(i));
	if (nameP === 0) {
		await setWsaError(c, WSAEFAULT);
		return c.ret(0);
	}
	const he = await c.callHle(WS2, 'gethostbyname', [nameP]);
	if (he === 0) return postAsync(c, hwnd, msg, buf, buflen, { error: await wsaError(c) });
	const h = readHostent(c, he);
	return postAsync(c, hwnd, msg, buf, buflen, { size: hostentSize(h), write: () => packHostent(c, buf, h) });
};
// WSAAsyncGetHostByAddr(hWnd, wMsg, addr, len, type, buf, buflen)
const asyncHostByAddr = async (c: CoverageCall): Promise<void> => {
	const [hwnd, msg, addr, len, type, buf, buflen] = [0, 1, 2, 3, 4, 5, 6].map((i) => c.arg(i));
	if (addr === 0) {
		await setWsaError(c, WSAEFAULT);
		return c.ret(0);
	}
	const he = await c.callHle(WS2, 'gethostbyaddr', [addr, len, type]);
	if (he === 0) return postAsync(c, hwnd, msg, buf, buflen, { error: await wsaError(c) });
	const h = readHostent(c, he);
	return postAsync(c, hwnd, msg, buf, buflen, { size: hostentSize(h), write: () => packHostent(c, buf, h) });
};
// WSAAsyncGetServByName(hWnd, wMsg, name, proto, buf, buflen) and
// WSAAsyncGetServByPort(hWnd, wMsg, port, proto, buf, buflen)
const asyncServ = (fn: 'getservbyname' | 'getservbyport') => async (c: CoverageCall): Promise<void> => {
	const [hwnd, msg, key, proto, buf, buflen] = [0, 1, 2, 3, 4, 5].map((i) => c.arg(i));
	if (fn === 'getservbyname' && key === 0) {
		await setWsaError(c, WSAEFAULT);
		return c.ret(0);
	}
	const se = await c.callHle(WS2, fn, [key, proto]);
	if (se === 0) return postAsync(c, hwnd, msg, buf, buflen, { error: await wsaError(c) });
	const s = readServent(c, se);
	return postAsync(c, hwnd, msg, buf, buflen, { size: serventSize(s), write: () => packServent(c, buf, s) });
};
// WSAAsyncGetProtoByName(hWnd, wMsg, name, buf, buflen) and
// WSAAsyncGetProtoByNumber(hWnd, wMsg, number, buf, buflen)
const asyncProto = (byName: boolean) => async (c: CoverageCall): Promise<void> => {
	const [hwnd, msg, key, buf, buflen] = [0, 1, 2, 3, 4].map((i) => c.arg(i));
	if (byName && key === 0) {
		await setWsaError(c, WSAEFAULT);
		return c.ret(0);
	}
	const p = byName ? protoByName(c.str(key, false)) : PROTOCOLS.find((e) => e[1] === (key | 0));
	if (!p) return postAsync(c, hwnd, msg, buf, buflen, { error: WSANO_DATA });
	return postAsync(c, hwnd, msg, buf, buflen, { size: protoentSize(p), write: () => packProtoent(c, buf, p) });
};

def(BOTH, ['WSAAsyncGetHostByName', 'Ordinal#103'], 5, asyncHostByName);
def(BOTH, ['WSAAsyncGetHostByAddr', 'Ordinal#102'], 7, asyncHostByAddr);
def(BOTH, ['WSAAsyncGetServByName', 'Ordinal#107'], 6, asyncServ('getservbyname'));
def(BOTH, ['WSAAsyncGetServByPort', 'Ordinal#106'], 6, asyncServ('getservbyport'));
def(BOTH, ['WSAAsyncGetProtoByName', 'Ordinal#105'], 5, asyncProto(true));
def(BOTH, ['WSAAsyncGetProtoByNumber', 'Ordinal#104'], 5, asyncProto(false));

// WSACancelAsyncRequest(hAsyncTaskHandle): a reply still in the queue is withdrawn; one already
// delivered is WSAEALREADY, an unknown handle WSAEINVAL
def(BOTH, ['WSACancelAsyncRequest', 'Ordinal#108'], 1, async (c) => {
	const h = c.arg(0);
	const s = taskState(c);
	const t = s.done.get(h);
	if (!t) {
		await setWsaError(c, WSAEINVAL);
		return c.ret(SOCKET_ERROR);
	}
	const q = c.host.messageQueue;
	const i = q.findIndex((m) => m.hwnd === t.hwnd && m.message === t.msg && m.wParam === h);
	if (i < 0) {
		await setWsaError(c, WSAEALREADY);
		return c.ret(SOCKET_ERROR);
	}
	q.splice(i, 1);
	s.done.delete(h);
	c.ret(0);
});

// wsock32 #113 and ws2_32 #113 are WSACancelBlockingCall
defForward(WSOCK, 'Ordinal#113', WS2, 'WSACancelBlockingCall');
defForward(WS2, 'Ordinal#113', WS2, 'WSACancelBlockingCall');

// ---------------------------------------------------------------------------
// WSADuplicateSocketA/W(s, dwProcessId, lpProtocolInfo): the MSAFD Tcpip provider entry for the
// socket, with dwProviderReserved naming the socket for WSASocket(FROM_PROTOCOL_INFO)

const MSAFD_PROVIDER = [0xe70f1aa0, 0xab8b, 0x11cf, 0x8c, 0xa3, 0x00, 0x80, 0x5f, 0x48, 0xa1, 0x92];

def(WS2, ['WSADuplicateSocketA', 'WSADuplicateSocketW'], 3, async (c) => {
	const [s, , info] = [c.arg(0), c.arg(1), c.arg(2)];
	const wide = c.fn.endsWith('W');
	const tv = c.scratch(8);
	c.mem.writeU32(tv + 4, 4);
	const r = await c.callHle(WS2, 'getsockopt', [s, 0xffff, 0x1008, tv, tv + 4]); // SOL_SOCKET, SO_TYPE
	const type = c.mem.readU32(tv);
	c.mem.heapFree(tv);
	if (r !== 0) {
		await setWsaError(c, WSAENOTSOCK);
		return c.ret(SOCKET_ERROR);
	}
	if (info === 0) {
		await setWsaError(c, WSAEFAULT);
		return c.ret(SOCKET_ERROR);
	}
	const tcp = type !== 2; // SOCK_DGRAM
	const m = c.mem;
	m.zero(info, wide ? 628 : 372);
	m.writeU32(info, tcp ? 0x2_0066 : 0x2_0609); // dwServiceFlags1
	m.writeU32(info + 16, 0x8); // PFL_MATCHES_PROTOCOL_ZERO
	m.writeU32(info + 20, MSAFD_PROVIDER[0]);
	m.writeU16(info + 24, MSAFD_PROVIDER[1]);
	m.writeU16(info + 26, MSAFD_PROVIDER[2]);
	for (let i = 0; i < 8; i++) m.writeU8(info + 28 + i, MSAFD_PROVIDER[3 + i]);
	m.writeU32(info + 36, tcp ? 1001 : 1002); // dwCatalogEntryId
	m.writeU32(info + 40, 1); // ProtocolChain.ChainLen = BASE_PROTOCOL
	m.writeU32(info + 72, 2); // iVersion
	m.writeU32(info + 76, 2); // AF_INET
	m.writeU32(info + 80, 16);
	m.writeU32(info + 84, 16);
	m.writeU32(info + 88, tcp ? 1 : 2);
	m.writeU32(info + 92, tcp ? 6 : 17);
	m.writeU32(info + 108, tcp ? 0 : 0xffbb); // dwMessageSize
	m.writeU32(info + 112, s); // dwProviderReserved
	c.putStr(info + 116, tcp ? 'MSAFD Tcpip [TCP/IP]' : 'MSAFD Tcpip [UDP/IP]', 256, wide);
	c.ret(0);
});

// ---------------------------------------------------------------------------
// WSAHtonl / WSANtohl / WSANtohs / getnameinfo and mswsock AcceptEx helpers

const WSAEAFNOSUPPORT = 10047;
const bswap32 = (v: number): number =>
	(((v & 0xff) << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | ((v >>> 24) & 0xff)) >>> 0;
const bswap16 = (v: number): number => (((v & 0xff) << 8) | ((v >>> 8) & 0xff)) & 0xffff;

def(WS2, ['WSAHtonl', 'WSANtohl'], 3, async (c) => {
	const [, val, outPtr] = [c.arg(0), c.arg(1), c.arg(2)];
	if (outPtr === 0) {
		await setWsaError(c, WSAEFAULT);
		return c.ret(SOCKET_ERROR);
	}
	c.mem.writeU32(outPtr, bswap32(val));
	c.ret(0);
});

def(WS2, 'WSANtohs', 3, async (c) => {
	const [, val, outPtr] = [c.arg(0), c.arg(1), c.arg(2)];
	if (outPtr === 0) {
		await setWsaError(c, WSAEFAULT);
		return c.ret(SOCKET_ERROR);
	}
	c.mem.writeU16(outPtr, bswap16(val));
	c.ret(0);
});

function formatIpv6(bytes: Uint8Array): string {
	const groups: number[] = [];
	for (let i = 0; i < 16; i += 2) groups.push((bytes[i] << 8) | bytes[i + 1]);
	let bestStart = -1;
	let bestLen = 0;
	for (let i = 0; i < 8; ) {
		if (groups[i] !== 0) {
			i++;
			continue;
		}
		let j = i;
		while (j < 8 && groups[j] === 0) j++;
		if (j - i > bestLen && j - i >= 2) {
			bestStart = i;
			bestLen = j - i;
		}
		i = j;
	}
	if (bestStart < 0) return groups.map((g) => g.toString(16)).join(':');
	const left = groups.slice(0, bestStart).map((g) => g.toString(16)).join(':');
	const right = groups.slice(bestStart + bestLen).map((g) => g.toString(16)).join(':');
	return `${left}::${right}`;
}

defBoth(WS2, 'getnameinfo', 7, async (c) => {
	const [sa, saLen, nodeBuf, nodeSize, svcBuf, svcSize] = [
		c.arg(0),
		c.arg(1),
		c.arg(2),
		c.arg(3),
		c.arg(4),
		c.arg(5),
	];
	if (sa === 0 || saLen < 16) {
		await setWsaError(c, WSAEFAULT);
		return c.ret(WSAEFAULT);
	}
	const family = c.mem.readU16(sa);
	const port = bswap16(c.mem.readU16(sa + 2));
	let hostStr: string;
	if (family === 2) {
		const b0 = c.mem.readU8(sa + 4);
		const b1 = c.mem.readU8(sa + 5);
		const b2 = c.mem.readU8(sa + 6);
		const b3 = c.mem.readU8(sa + 7);
		hostStr = `${b0}.${b1}.${b2}.${b3}`;
	} else if (family === 23 && saLen >= 28) {
		hostStr = formatIpv6(c.mem.readBytes(sa + 8, 16));
	} else {
		await setWsaError(c, WSAEAFNOSUPPORT);
		return c.ret(WSAEAFNOSUPPORT);
	}
	if (nodeBuf !== 0) {
		if (nodeSize <= hostStr.length) {
			await setWsaError(c, WSAEFAULT);
			return c.ret(WSAEFAULT);
		}
		c.putStr(nodeBuf, hostStr, nodeSize, false);
	}
	if (svcBuf !== 0) {
		const svcStr = String(port);
		if (svcSize <= svcStr.length) {
			await setWsaError(c, WSAEFAULT);
			return c.ret(WSAEFAULT);
		}
		c.putStr(svcBuf, svcStr, svcSize, false);
	}
	c.ret(0);
});

const MSWSOCK = 'mswsock.dll';
const WSA_IO_PENDING = 997;

def(MSWSOCK, 'AcceptEx', 8, async (c) => {
	const [sListen, sAccept, outBuf, , localLen, remoteLen, bytesOut] = [
		c.arg(0),
		c.arg(1),
		c.arg(2),
		c.arg(3),
		c.arg(4),
		c.arg(5),
		c.arg(6),
	];
	if (sListen === 0 || sAccept === 0 || outBuf === 0 || localLen < 16 || remoteLen < 16) {
		await setWsaError(c, WSAEFAULT);
		return c.ret(0);
	}
	if (bytesOut !== 0) c.mem.writeU32(bytesOut, 0);
	await setWsaError(c, WSA_IO_PENDING);
	c.ret(0);
});

def(MSWSOCK, 'GetAcceptExSockaddrs', 8, (c) => {
	const [outBuf, recvLen, localLen, remoteLen, ppLocal, pLocalLen, ppRemote, pRemoteLen] = [
		c.arg(0),
		c.arg(1),
		c.arg(2),
		c.arg(3),
		c.arg(4),
		c.arg(5),
		c.arg(6),
		c.arg(7),
	];
	const localPtr = (outBuf + recvLen) >>> 0;
	const remotePtr = (localPtr + localLen) >>> 0;
	const localFamily = outBuf !== 0 ? c.mem.readU16(localPtr) : 2;
	const remoteFamily = outBuf !== 0 ? c.mem.readU16(remotePtr) : 2;
	if (ppLocal !== 0) c.mem.writeU32(ppLocal, localPtr);
	if (pLocalLen !== 0) c.mem.writeU32(pLocalLen, localFamily === 23 && localLen >= 28 ? 28 : 16);
	if (ppRemote !== 0) c.mem.writeU32(ppRemote, remotePtr);
	if (pRemoteLen !== 0) c.mem.writeU32(pRemoteLen, remoteFamily === 23 && remoteLen >= 28 ? 28 : 16);
	c.ret(0);
});
