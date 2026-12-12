// Win32 networking HLE for winhttp.dll, wininet.dll, ws2_32.dll, wsock32.dll,
// dnsapi.dll, iphlpapi.dll, and libcurl.dll.
// Uses a pluggable WinNetTransport so browser runs can route through stompFetch / Wisp
// while Node and unit tests default to globalThis.fetch or a mock transport.

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';
import { defaultWinNetStreamOpener, type WinNetStream, type WinNetStreamOpener } from './wispStream';

export interface WinNetFetchInit {
	method?: string;
	headers?: Record<string, string>;
	body?: Uint8Array;
}

export interface WinNetFetchResponse {
	status: number;
	statusText: string;
	headers: Record<string, string>;
	body: Uint8Array;
}

export interface WinNetTransport {
	fetch(url: string, init?: WinNetFetchInit): Promise<WinNetFetchResponse>;
	// raw Winsock streams; without one the engine uses the shared Wisp relay connection in a
	// browser context and the fetch based HTTP bridge elsewhere
	openStream?: WinNetStreamOpener;
}

export type ReadArgFn = (cpu: X86Cpu, index: number) => number;
export type ReturnStdcallFn = (cpu: X86Cpu, retVal: number, argCount: number) => void;

// Win32 error codes used by WinHTTP, WinINet, Winsock, DNS, and IP Helper
const ERROR_SUCCESS = 0;
const ERROR_INVALID_HANDLE = 6;
const ERROR_NOT_ENOUGH_MEMORY = 8;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_BUFFER_OVERFLOW = 111;
const ERROR_INSUFFICIENT_BUFFER = 122;
const ERROR_INVALID_NAME = 123;
const ERROR_IO_PENDING = 997;
const DNS_INFO_NO_RECORDS = 9501;
const ERROR_WINHTTP_INVALID_URL = 12005;
const ERROR_WINHTTP_CANNOT_CONNECT = 12029;
const ERROR_WINHTTP_HEADER_NOT_FOUND = 12150;

// WinHTTP / WinINet flags and query constants
const WINHTTP_FLAG_SECURE = 0x0080_0000;
const WINHTTP_ADDREQ_FLAG_COALESCE_WITH_SEMICOLON = 0x0100_0000;
const WINHTTP_ADDREQ_FLAG_ADD_IF_NEW = 0x1000_0000;
const WINHTTP_ADDREQ_FLAG_ADD = 0x2000_0000;
const WINHTTP_ADDREQ_FLAG_COALESCE = 0x4000_0000;
const WINHTTP_ADDREQ_FLAG_REPLACE = 0x8000_0000;

export const WINHTTP_QUERY_CONTENT_TYPE = 1;
export const WINHTTP_QUERY_CONTENT_LENGTH = 5;
export const WINHTTP_QUERY_DATE = 9;
export const WINHTTP_QUERY_STATUS_CODE = 19;
export const WINHTTP_QUERY_STATUS_TEXT = 20;
export const WINHTTP_QUERY_RAW_HEADERS = 21;
export const WINHTTP_QUERY_RAW_HEADERS_CRLF = 22;
export const WINHTTP_QUERY_LOCATION = 33;
export const WINHTTP_QUERY_SERVER = 37;
export const WINHTTP_QUERY_USER_AGENT = 39;
export const WINHTTP_QUERY_SET_COOKIE = 43;
export const WINHTTP_QUERY_CACHE_CONTROL = 49;
export const WINHTTP_QUERY_ETAG = 54;
export const WINHTTP_QUERY_CUSTOM = 65535;
export const WINHTTP_QUERY_FLAG_NUMBER = 0x2000_0000;
export const WINHTTP_QUERY_FLAG_REQUEST_HEADERS = 0x8000_0000;

// URL scheme constants
const WINHTTP_SCHEME_HTTP = 1;
const WINHTTP_SCHEME_HTTPS = 2;
const WINHTTP_SCHEME_FTP = 3;

const INTERNET_SCHEME_FTP = 1;
const INTERNET_SCHEME_HTTP = 3;
const INTERNET_SCHEME_HTTPS = 4;

const INTERNET_CONNECTION_LAN = 0x02;

// Winsock constants
const SOCKET_ERROR = -1;
const INVALID_SOCKET = 0xffff_ffff;
const AF_INET = 2;
const AF_INET6 = 23;
const SOCK_STREAM = 1;
const SOCK_DGRAM = 2;
const IPPROTO_TCP = 6;
const IPPROTO_UDP = 17;
const MSG_PEEK = 0x02;
const FIONREAD = 0x4004_667f;
const FIONBIO = 0x8004_667e;
const SIO_KEEPALIVE_VALS = 0x9800_0004;
const SIO_UDP_CONNRESET = 0x9800_000c;
const SIO_LOOPBACK_FAST_PATH = 0x9800_0010;
const SIO_GET_EXTENSION_FUNCTION_POINTER = 0xc800_0006;

const POLLHUP = 0x0002;
const POLLNVAL = 0x0004;
const POLLWRNORM = 0x0010;
const POLLRDNORM = 0x0100;

const FD_READ = 0x0001;
const FD_WRITE = 0x0002;
const FD_CONNECT = 0x0010;
const FD_CLOSE = 0x0020;

const WSA_WAIT_EVENT_0 = 0x0000_0000;
const WSA_WAIT_TIMEOUT = 0x0000_0102;
const WSA_WAIT_FAILED = 0xffff_ffff;

const WSAEFAULT = 10014;
const WSAEINVAL = 10022;
const WSAEWOULDBLOCK = 10035;
const WSAENOTSOCK = 10038;
const WSAEOPNOTSUPP = 10045;
const WSAEAFNOSUPPORT = 10047;
const WSAENOTCONN = 10057;
const WSAECONNRESET = 10054;
const WSAECONNREFUSED = 10061;
const WSAETIMEDOUT = 10060;
const WSAHOST_NOT_FOUND = 11001;

// Wisp close reasons: 0x02 voluntary, 0x41 unreachable, 0x42 timed out, 0x43 refused
const WISP_CLOSE_VOLUNTARY = 0x02;

// DNS constants
const DNS_TYPE_A = 1;
const DNS_TYPE_AAAA = 28;
const DNS_TYPE_ANY = 255;

// WinHTTP proxy constants
const WINHTTP_ACCESS_TYPE_NO_PROXY = 1;

// IP Helper virtual adapter constants
const VIBE_ADAPTER_IF_INDEX = 1;
const VIBE_ADAPTER_IF_TYPE_ETHERNET = 6;
const VIBE_ADAPTER_LUID = (BigInt(VIBE_ADAPTER_IF_TYPE_ETHERNET) << 48n) | (1n << 24n);
const VIBE_ADAPTER_NAME = '{VIBEOS-ETH0-0000-0000-000000000001}';
const VIBE_ADAPTER_DESC = 'vibeOS Virtual Wisp Network Adapter';
const VIBE_ADAPTER_FRIENDLY = 'vibeOS Ethernet';
const VIBE_ADAPTER_MAC = new Uint8Array([0x02, 0x56, 0x49, 0x42, 0x45, 0x01]);
const VIBE_ADAPTER_IPV4 = '10.0.2.15';
const VIBE_ADAPTER_MASK = '255.255.255.0';
const VIBE_ADAPTER_GW = '10.0.2.2';
const VIBE_ADAPTER_DNS = '1.1.1.1';

// libcurl constants
export const CURLE_OK = 0;
export const CURLE_UNSUPPORTED_PROTOCOL = 1;
export const CURLE_URL_MALFORMAT = 3;
export const CURLE_COULDNT_CONNECT = 7;
export const CURLE_WRITE_ERROR = 23;
export const CURLE_BAD_FUNCTION_ARGUMENT = 43;

export const CURLOPT_WRITEDATA = 10001;
export const CURLOPT_URL = 10002;
export const CURLOPT_POSTFIELDS = 10015;
export const CURLOPT_USERAGENT = 10018;
export const CURLOPT_HTTPHEADER = 10023;
export const CURLOPT_CUSTOMREQUEST = 10036;
export const CURLOPT_POST = 47;
export const CURLOPT_FOLLOWLOCATION = 52;
export const CURLOPT_POSTFIELDSIZE = 60;
export const CURLOPT_WRITEFUNCTION = 20011;

export const CURLINFO_RESPONSE_CODE = 0x0020_0002;
export const CURLINFO_CONTENT_TYPE = 0x0010_0012;
export const CURLINFO_SIZE_DOWNLOAD_T = 0x0060_0008;

const CURL_ERROR_STRINGS: Record<number, string> = {
	[CURLE_OK]: 'No error',
	[CURLE_UNSUPPORTED_PROTOCOL]: 'Unsupported protocol',
	[CURLE_URL_MALFORMAT]: 'URL using bad/illegal format or missing URL',
	[CURLE_COULDNT_CONNECT]: 'Could not connect to server',
	[CURLE_WRITE_ERROR]: 'Failed writing received data to disk/application',
	[CURLE_BAD_FUNCTION_ARGUMENT]: 'A libcurl function was given a bad argument',
};

const QUERY_HEADER_NAMES: Record<number, string> = {
	[WINHTTP_QUERY_CONTENT_TYPE]: 'content-type',
	[WINHTTP_QUERY_CONTENT_LENGTH]: 'content-length',
	[WINHTTP_QUERY_DATE]: 'date',
	[WINHTTP_QUERY_LOCATION]: 'location',
	[WINHTTP_QUERY_SERVER]: 'server',
	[WINHTTP_QUERY_USER_AGENT]: 'user-agent',
	[WINHTTP_QUERY_SET_COOKIE]: 'set-cookie',
	[WINHTTP_QUERY_CACHE_CONTROL]: 'cache-control',
	[WINHTTP_QUERY_ETAG]: 'etag',
};

const HTTP_STATUS_TEXT: Record<number, string> = {
	200: 'OK',
	201: 'Created',
	204: 'No Content',
	301: 'Moved Permanently',
	302: 'Found',
	304: 'Not Modified',
	400: 'Bad Request',
	401: 'Unauthorized',
	403: 'Forbidden',
	404: 'Not Found',
	500: 'Internal Server Error',
	502: 'Bad Gateway',
	503: 'Service Unavailable',
};

function defaultStatusText(status: number): string {
	return HTTP_STATUS_TEXT[status] ?? 'OK';
}

export function createFetchWinNetTransport(
	fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
): WinNetTransport {
	return {
		async fetch(url: string, init?: WinNetFetchInit): Promise<WinNetFetchResponse> {
			const reqInit: RequestInit = {
				method: init?.method ?? 'GET',
				headers: init?.headers,
			};
			if (init?.body && init.body.byteLength > 0) {
				reqInit.body = new Uint8Array(init.body);
			}
			const res = await fetchFn(url, reqInit);
			const headers: Record<string, string> = {};
			res.headers.forEach((value, key) => {
				headers[key] = value;
			});
			const buf = new Uint8Array(await res.arrayBuffer());
			return {
				status: res.status,
				statusText: res.statusText || defaultStatusText(res.status),
				headers,
				body: buf,
			};
		},
	};
}

export function createDefaultWinNetTransport(): WinNetTransport {
	return createFetchWinNetTransport((url, init) => globalThis.fetch(url, init));
}

interface NetSessionHandle {
	kind: 'session';
	handle: number;
	userAgent: string;
	accessType: number;
	proxyName: string;
	flags: number;
	options: Map<number, number>;
	timeouts: {
		resolve: number;
		connect: number;
		send: number;
		receive: number;
	};
}

interface NetConnectHandle {
	kind: 'connect';
	handle: number;
	sessionHandle: number;
	host: string;
	port: number;
	username: string;
	password: string;
	service: number;
	options: Map<number, number>;
}

interface NetHeaderEntry {
	name: string;
	value: string;
}

interface NetRequestHandle {
	kind: 'request';
	handle: number;
	connectHandle: number;
	sessionHandle: number;
	method: string;
	directUrl: string | null;
	objectName: string;
	httpVersion: string;
	isHttps: boolean;
	requestHeaders: Map<string, NetHeaderEntry>;
	requestBodyParts: Uint8Array[];
	expectedBodyLength: number;
	sent: boolean;
	received: boolean;
	responseStatus: number;
	responseStatusText: string;
	responseHeaders: Record<string, string>;
	responseBody: Uint8Array;
	readOffset: number;
	options: Map<number, number>;
}

type NetHandle = NetSessionHandle | NetConnectHandle | NetRequestHandle;

interface GuestSocket {
	handle: number;
	af: number;
	type: number;
	protocol: number;
	nonBlocking: boolean;
	connected: boolean;
	remoteHost: string;
	remoteIp: number;
	remotePort: number;
	localIp: number;
	localPort: number;
	shutdownRecv: boolean;
	shutdownSend: boolean;
	eventHandle: number;
	eventMask: number;
	connectEventPending: boolean;
	options: Map<string, Uint8Array>;
	sendBuf: Uint8Array;
	recvBuf: Uint8Array;
	recvOffset: number;
	// Wisp stream behind a connected SOCK_STREAM socket; null on the HTTP bridge path
	stream?: WinNetStream | null;
	// SOCK_DGRAM: one Wisp UDP stream per destination host:port
	udpStreams?: Map<string, WinNetStream>;
	receivedAny?: boolean;
}

interface WsaEventObject {
	handle: number;
	signaled: boolean;
	socketHandle: number;
	networkEvents: number;
}

interface DnsRecordAlloc {
	recordAddr: number;
	nameAddr: number;
}

interface AddrInfoAlloc {
	structAddr: number;
	sockaddrAddr: number;
	canonAddr: number;
}

interface CurlEasyHandle {
	handle: number;
	url: string;
	customRequest: string | null;
	userAgent: string;
	isPost: boolean;
	followLocation: boolean;
	postFieldsPtr: number;
	postFieldSize: number;
	httpHeaderSlist: number;
	writeFunction: number;
	writeData: number;
	responseCode: number;
	responseContentType: string;
	responseBody: Uint8Array;
}

function concatUint8Arrays(parts: Uint8Array[]): Uint8Array {
	let total = 0;
	for (const part of parts) total += part.byteLength;
	if (total === 0) return new Uint8Array(0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.byteLength;
	}
	return out;
}

function swap16(v: number): number {
	const u = v & 0xffff;
	return ((u & 0xff) << 8) | ((u >>> 8) & 0xff);
}

function swap32(v: number): number {
	const u = v >>> 0;
	return (
		((u & 0x0000_00ff) << 24) |
		((u & 0x0000_ff00) << 8) |
		((u >>> 8) & 0x0000_ff00) |
		((u >>> 24) & 0x0000_00ff)
	) >>> 0;
}

function parseIpv4ToNetOrder(text: string): number | null {
	const trimmed = text.trim();
	const parts = trimmed.split('.');
	if (parts.length !== 4) return null;
	let out = 0;
	for (let i = 0; i < 4; i++) {
		if (!/^\d+$/.test(parts[i])) return null;
		const n = Number(parts[i]);
		if (n < 0 || n > 255) return null;
		out |= (n & 0xff) << (i * 8);
	}
	return out >>> 0;
}

function formatNetOrderIpv4(ip: number): string {
	const u = ip >>> 0;
	return `${u & 0xff}.${(u >>> 8) & 0xff}.${(u >>> 16) & 0xff}.${(u >>> 24) & 0xff}`;
}

function parseIpv6ToBytes(text: string): Uint8Array | null {
	let s = text.trim();
	const zoneIdx = s.indexOf('%');
	if (zoneIdx >= 0) s = s.slice(0, zoneIdx);
	if (s.length === 0) return null;

	// Handle embedded IPv4 suffix (e.g. ::ffff:192.0.2.128)
	const lastColon = s.lastIndexOf(':');
	if (lastColon >= 0 && s.indexOf('.', lastColon) >= 0) {
		const ipv4Net = parseIpv4ToNetOrder(s.slice(lastColon + 1));
		if (ipv4Net === null) return null;
		const hi = ((ipv4Net & 0xff) << 8) | ((ipv4Net >>> 8) & 0xff);
		const lo = (((ipv4Net >>> 16) & 0xff) << 8) | ((ipv4Net >>> 24) & 0xff);
		s = `${s.slice(0, lastColon + 1)}${hi.toString(16)}:${lo.toString(16)}`;
	}

	const parts = s.split('::');
	if (parts.length > 2) return null;

	const left = parts[0].length > 0 ? parts[0].split(':') : [];
	const right = parts.length === 2 && parts[1].length > 0 ? parts[1].split(':') : [];
	const totalExplicit = left.length + right.length;
	if (parts.length === 1 && totalExplicit !== 8) return null;
	if (parts.length === 2 && totalExplicit > 7) return null;

	const zeros = parts.length === 2 ? 8 - totalExplicit : 0;
	const groups: number[] = [];
	const parseGroup = (g: string): number | null => {
		if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
		return Number.parseInt(g, 16);
	};

	for (const g of left) {
		const v = parseGroup(g);
		if (v === null) return null;
		groups.push(v);
	}
	for (let i = 0; i < zeros; i++) groups.push(0);
	for (const g of right) {
		const v = parseGroup(g);
		if (v === null) return null;
		groups.push(v);
	}
	if (groups.length !== 8) return null;

	const out = new Uint8Array(16);
	for (let i = 0; i < 8; i++) {
		out[i * 2] = (groups[i] >>> 8) & 0xff;
		out[i * 2 + 1] = groups[i] & 0xff;
	}
	return out;
}

function formatIpv6Bytes(bytes: Uint8Array): string {
	const groups: number[] = [];
	for (let i = 0; i < 8; i++) {
		groups.push(((bytes[i * 2] << 8) | bytes[i * 2 + 1]) & 0xffff);
	}
	// Find longest run of consecutive zero groups (length >= 2)
	let bestStart = -1;
	let bestLen = 0;
	let curStart = -1;
	let curLen = 0;
	for (let i = 0; i < 8; i++) {
		if (groups[i] === 0) {
			if (curStart < 0) curStart = i;
			curLen++;
			if (curLen > bestLen) {
				bestStart = curStart;
				bestLen = curLen;
			}
		} else {
			curStart = -1;
			curLen = 0;
		}
	}
	if (bestLen < 2) {
		return groups.map((g) => g.toString(16)).join(':');
	}
	const head = groups.slice(0, bestStart).map((g) => g.toString(16)).join(':');
	const tail = groups.slice(bestStart + bestLen).map((g) => g.toString(16)).join(':');
	return `${head}::${tail}`;
}

export class Win32NetEngine {
	private transport: WinNetTransport;
	private nextNetHandle = 0x4000_0100;
	private readonly handles = new Map<number, NetHandle>();
	private readonly globalOptions = new Map<number, number>();

	// Winsock state
	private wsaRefCount = 0;
	private wsaLastError = 0;
	private hostname = 'vibeos';
	private nextSocketHandle = 0x0100;
	private readonly sockets = new Map<number, GuestSocket>();
	private readonly hostToIp = new Map<string, number>();
	private readonly ipToHost = new Map<number, string>();
	private nextVirtualIpCounter = 1;
	private inetNtoaBufAddr = 0;
	private hostentBufAddr = 0;
	private readonly addrInfoAllocs = new Map<number, AddrInfoAlloc>();
	private nextWsaEventHandle = 0x4200_0100;
	private readonly wsaEvents = new Map<number, WsaEventObject>();
	private readonly dnsRecordAllocs = new Map<number, DnsRecordAlloc>();
	private nextNotifyHandle = 0x4300_0100;

	// libcurl state
	private nextCurlHandle = 0x4100_0100;
	private readonly curlHandles = new Map<number, CurlEasyHandle>();
	private readonly curlSlistNodes = new Set<number>();
	private curlVersionStrAddr = 0;
	private readonly curlErrorStrAddrs = new Map<number, number>();

	private readonly relayStreams: WinNetStreamOpener | null = defaultWinNetStreamOpener();

	constructor(transport?: WinNetTransport) {
		this.transport = transport ?? createDefaultWinNetTransport();
	}

	private streamOpener(): WinNetStreamOpener | null {
		return this.transport.openStream ?? this.relayStreams;
	}

	// moves what the relay delivered into recvBuf, so recv, FIONREAD, select, WSAPoll and the
	// event objects all see one buffer; a closed stream becomes shutdownRecv (FD_CLOSE, EOF)
	private pullStream(sock: GuestSocket): void {
		const s = sock.stream;
		if (!s) return;
		if (s.available > 0) {
			const data = s.read(s.available);
			if (data) {
				sock.recvBuf = concatUint8Arrays([sock.recvBuf.subarray(sock.recvOffset), data]);
				sock.recvOffset = 0;
				sock.receivedAny = true;
			}
		}
		if (s.closed) sock.shutdownRecv = true;
	}

	private udpStreamFor(sock: GuestSocket, opener: WinNetStreamOpener, host: string, port: number): WinNetStream {
		sock.udpStreams ??= new Map();
		const key = `${host}:${port}`;
		let u = sock.udpStreams.get(key);
		if (!u || u.closed) {
			u = opener(host, port, 'udp');
			u.onReadable = () => this.signalSocketEvent(sock);
			sock.udpStreams.set(key, u);
		}
		return u;
	}

	private streamErrorFor(sock: GuestSocket): number {
		const s = sock.stream;
		if (!s || !s.closed || s.closeReason === WISP_CLOSE_VOLUNTARY) return 0;
		if (sock.receivedAny) return WSAECONNRESET;
		if (s.closeReason === 0x42) return WSAETIMEDOUT;
		return WSAECONNREFUSED;
	}

	private signalSocketEvent(sock: GuestSocket): void {
		if (sock.eventHandle === 0) return;
		const ev = this.wsaEvents.get(sock.eventHandle);
		if (!ev) return;
		this.pullStream(sock);
		if ((this.computeSocketNetworkEvents(sock) & sock.eventMask) !== 0) ev.signaled = true;
	}

	// blocks the calling guest thread until one of the streams has data or closes
	private async waitAnyStream(socks: GuestSocket[], timeoutMs: number): Promise<void> {
		const streams: WinNetStream[] = [];
		for (const s of socks) {
			if (s.stream) streams.push(s.stream);
			if (s.udpStreams) streams.push(...s.udpStreams.values());
		}
		if (streams.length === 0 || timeoutMs === 0) return;
		const cap = timeoutMs < 0 ? 0 : timeoutMs;
		await Promise.race(streams.map((st) => st.waitReadable(cap)));
	}

	setTransport(transport: WinNetTransport): void {
		this.transport = transport;
	}

	getTransport(): WinNetTransport {
		return this.transport;
	}

	reset(): void {
		this.handles.clear();
		this.globalOptions.clear();
		this.sockets.clear();
		this.hostToIp.clear();
		this.ipToHost.clear();
		this.addrInfoAllocs.clear();
		this.wsaEvents.clear();
		this.dnsRecordAllocs.clear();
		this.curlHandles.clear();
		this.curlSlistNodes.clear();
		this.curlErrorStrAddrs.clear();
		this.wsaRefCount = 0;
		this.wsaLastError = 0;
		this.inetNtoaBufAddr = 0;
		this.hostentBufAddr = 0;
		this.curlVersionStrAddr = 0;
		this.nextNetHandle = 0x4000_0100;
		this.nextSocketHandle = 0x0100;
		this.nextWsaEventHandle = 0x4200_0100;
		this.nextNotifyHandle = 0x4300_0100;
		this.nextCurlHandle = 0x4100_0100;
		this.nextVirtualIpCounter = 1;
	}

	async dispatch(
		dll: string,
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
		onHleThunk?: (thunkAddr: number) => void,
	): Promise<boolean> {
		const lowerDll = dll.toLowerCase();
		if (lowerDll === 'winhttp.dll') {
			return this.dispatchWinHttp(fn, cpu, mem, readArg, returnStdcall);
		}
		if (lowerDll === 'wininet.dll') {
			return this.dispatchWinInet(fn, cpu, mem, readArg, returnStdcall);
		}
		if (lowerDll === 'ws2_32.dll' || lowerDll === 'wsock32.dll') {
			return this.dispatchWinsock(fn, cpu, mem, readArg, returnStdcall);
		}
		if (lowerDll === 'dnsapi.dll') {
			return this.dispatchDnsApi(fn, cpu, mem, readArg, returnStdcall);
		}
		if (lowerDll === 'iphlpapi.dll') {
			return this.dispatchIpHlpApi(fn, cpu, mem, readArg, returnStdcall);
		}
		if (lowerDll === 'libcurl.dll' || lowerDll === 'libcurl-4.dll' || lowerDll === 'libcurl-x86.dll') {
			return this.dispatchLibcurl(fn, cpu, mem, readArg, returnStdcall, onHleThunk);
		}
		return false;
	}

	private allocHandleId(): number {
		const id = this.nextNetHandle;
		this.nextNetHandle = (this.nextNetHandle + 4) >>> 0;
		return id;
	}

	private readString(mem: GuestMemory, ptr: number, isWide: boolean, lenChars?: number): string {
		if (ptr === 0) return '';
		if (lenChars !== undefined && lenChars !== 0xffff_ffff && lenChars > 0) {
			if (isWide) {
				let out = '';
				for (let i = 0; i < lenChars; i++) {
					const ch = mem.readU16((ptr + i * 2) >>> 0);
					if (ch === 0) break;
					out += String.fromCharCode(ch);
				}
				return out;
			}
			let out = '';
			for (let i = 0; i < lenChars; i++) {
				const ch = mem.readU8((ptr + i) >>> 0);
				if (ch === 0) break;
				out += String.fromCharCode(ch);
			}
			return out;
		}
		return isWide ? mem.readWString(ptr) : mem.readCString(ptr);
	}

	private readStringArray(mem: GuestMemory, arrayPtr: number, isWide: boolean): string[] {
		if (arrayPtr === 0) return [];
		const items: string[] = [];
		for (let i = 0; i < 64; i++) {
			const entryPtr = mem.readU32((arrayPtr + i * 4) >>> 0);
			if (entryPtr === 0) break;
			const value = this.readString(mem, entryPtr, isWide);
			if (value.length > 0) items.push(value);
		}
		return items;
	}

	private addHeadersToRequest(req: NetRequestHandle, rawHeaders: string, modifiers: number): void {
		const lines = rawHeaders.split(/\r?\n/);
		for (const line of lines) {
			const colon = line.indexOf(':');
			if (colon <= 0) continue;
			const name = line.slice(0, colon).trim();
			const value = line.slice(colon + 1).trim();
			if (name.length === 0) continue;
			const key = name.toLowerCase();
			const existing = req.requestHeaders.get(key);

			if ((modifiers & WINHTTP_ADDREQ_FLAG_ADD_IF_NEW) !== 0 && existing) {
				continue;
			}
			if ((modifiers & WINHTTP_ADDREQ_FLAG_REPLACE) !== 0) {
				if (value.length === 0) {
					req.requestHeaders.delete(key);
				} else {
					req.requestHeaders.set(key, { name, value });
				}
				continue;
			}
			if ((modifiers & WINHTTP_ADDREQ_FLAG_COALESCE_WITH_SEMICOLON) !== 0 && existing) {
				req.requestHeaders.set(key, { name: existing.name, value: `${existing.value}; ${value}` });
				continue;
			}
			if ((modifiers & WINHTTP_ADDREQ_FLAG_COALESCE) !== 0 && existing) {
				req.requestHeaders.set(key, { name: existing.name, value: `${existing.value}, ${value}` });
				continue;
			}
			if ((modifiers & WINHTTP_ADDREQ_FLAG_ADD) !== 0 || !existing) {
				req.requestHeaders.set(key, { name, value });
				continue;
			}
			req.requestHeaders.set(key, { name, value });
		}
	}

	private buildRequestUrl(req: NetRequestHandle): string {
		if (req.directUrl) return req.directUrl;
		const conn = this.handles.get(req.connectHandle);
		if (!conn || conn.kind !== 'connect') {
			return req.objectName;
		}
		const scheme = req.isHttps || conn.port === 443 ? 'https' : 'http';
		const defaultPort = scheme === 'https' ? 443 : 80;
		const portSuffix = conn.port !== 0 && conn.port !== defaultPort ? `:${conn.port}` : '';
		const path = req.objectName.startsWith('/') ? req.objectName : `/${req.objectName}`;
		return `${scheme}://${conn.host}${portSuffix}${path}`;
	}

	private async executeRequest(req: NetRequestHandle): Promise<boolean> {
		const url = this.buildRequestUrl(req);
		const headers: Record<string, string> = {};

		const session = this.handles.get(req.sessionHandle);
		if (session && session.kind === 'session' && session.userAgent.length > 0) {
			headers['User-Agent'] = session.userAgent;
		}
		for (const entry of req.requestHeaders.values()) {
			headers[entry.name] = entry.value;
		}

		const body = concatUint8Arrays(req.requestBodyParts);
		const init: WinNetFetchInit = {
			method: req.method,
			headers,
		};
		if (body.byteLength > 0) {
			init.body = body;
		}

		try {
			const res = await this.transport.fetch(url, init);
			req.sent = true;
			req.received = true;
			req.responseStatus = res.status;
			req.responseStatusText = res.statusText || defaultStatusText(res.status);
			req.responseHeaders = { ...res.headers };
			req.responseBody = res.body;
			req.readOffset = 0;
			return true;
		} catch {
			return false;
		}
	}

	private findResponseHeader(req: NetRequestHandle, headerName: string): string | null {
		const target = headerName.toLowerCase();
		for (const [k, v] of Object.entries(req.responseHeaders)) {
			if (k.toLowerCase() === target) return v;
		}
		return null;
	}

	private buildRawHeaders(req: NetRequestHandle, crlf: boolean): string {
		const sep = crlf ? '\r\n' : '\0';
		const lines: string[] = [`HTTP/1.1 ${req.responseStatus} ${req.responseStatusText}`];
		for (const [k, v] of Object.entries(req.responseHeaders)) {
			lines.push(`${k}: ${v}`);
		}
		return `${lines.join(sep)}${sep}${sep}`;
	}

	private handleQueryHeaders(
		mem: GuestMemory,
		req: NetRequestHandle,
		dwInfoLevel: number,
		customName: string,
		lpBuffer: number,
		lpdwBufferLength: number,
		isWide: boolean,
	): number {
		if (!req.received || lpdwBufferLength === 0) {
			mem.setLastError(ERROR_INVALID_PARAMETER);
			return 0;
		}

		const infoBase = dwInfoLevel & 0xffff;
		const asNumber = (dwInfoLevel & WINHTTP_QUERY_FLAG_NUMBER) !== 0;
		let value: string | null = null;

		if (infoBase === WINHTTP_QUERY_STATUS_CODE) {
			value = String(req.responseStatus);
		} else if (infoBase === WINHTTP_QUERY_STATUS_TEXT) {
			value = req.responseStatusText;
		} else if (infoBase === WINHTTP_QUERY_RAW_HEADERS_CRLF) {
			value = this.buildRawHeaders(req, true);
		} else if (infoBase === WINHTTP_QUERY_RAW_HEADERS) {
			value = this.buildRawHeaders(req, false);
		} else if (infoBase === WINHTTP_QUERY_CONTENT_LENGTH) {
			value = this.findResponseHeader(req, 'content-length') ?? String(req.responseBody.byteLength);
		} else if (infoBase === WINHTTP_QUERY_CUSTOM) {
			value = this.findResponseHeader(req, customName);
		} else if (QUERY_HEADER_NAMES[infoBase] !== undefined) {
			value = this.findResponseHeader(req, QUERY_HEADER_NAMES[infoBase]);
		}

		if (value === null) {
			mem.setLastError(ERROR_WINHTTP_HEADER_NOT_FOUND);
			return 0;
		}

		const availableBytes = mem.readU32(lpdwBufferLength);

		if (asNumber) {
			if (lpBuffer === 0 || availableBytes < 4) {
				mem.writeU32(lpdwBufferLength, 4);
				mem.setLastError(ERROR_INSUFFICIENT_BUFFER);
				return 0;
			}
			const numeric = Number.parseInt(value, 10);
			mem.writeU32(lpBuffer, Number.isNaN(numeric) ? 0 : numeric >>> 0);
			mem.writeU32(lpdwBufferLength, 4);
			mem.setLastError(0);
			return 1;
		}

		const charWidth = isWide ? 2 : 1;
		const dataBytes = value.length * charWidth;
		const requiredBytes = (value.length + 1) * charWidth;

		if (lpBuffer === 0 || availableBytes < requiredBytes) {
			mem.writeU32(lpdwBufferLength, requiredBytes);
			mem.setLastError(ERROR_INSUFFICIENT_BUFFER);
			return 0;
		}

		if (isWide) {
			for (let i = 0; i < value.length; i++) {
				mem.writeU16((lpBuffer + i * 2) >>> 0, value.charCodeAt(i) & 0xffff);
			}
			mem.writeU16((lpBuffer + value.length * 2) >>> 0, 0);
		} else {
			for (let i = 0; i < value.length; i++) {
				mem.writeU8((lpBuffer + i) >>> 0, value.charCodeAt(i) & 0xff);
			}
			mem.writeU8((lpBuffer + value.length) >>> 0, 0);
		}

		mem.writeU32(lpdwBufferLength, dataBytes);
		mem.setLastError(0);
		return 1;
	}

	private handleCrackUrl(
		mem: GuestMemory,
		urlPtr: number,
		urlLen: number,
		componentsPtr: number,
		isWide: boolean,
		isWinHttp: boolean,
	): number {
		if (urlPtr === 0 || componentsPtr === 0) {
			mem.setLastError(ERROR_INVALID_PARAMETER);
			return 0;
		}

		const urlStr = this.readString(mem, urlPtr, isWide, urlLen > 0 ? urlLen : undefined);
		let parsed: URL;
		try {
			parsed = new URL(urlStr);
		} catch {
			mem.setLastError(ERROR_WINHTTP_INVALID_URL);
			return 0;
		}

		const schemeName = parsed.protocol.replace(/:$/, '').toLowerCase();
		let schemeId = 0;
		if (schemeName === 'http') {
			schemeId = isWinHttp ? WINHTTP_SCHEME_HTTP : INTERNET_SCHEME_HTTP;
		} else if (schemeName === 'https') {
			schemeId = isWinHttp ? WINHTTP_SCHEME_HTTPS : INTERNET_SCHEME_HTTPS;
		} else if (schemeName === 'ftp') {
			schemeId = isWinHttp ? WINHTTP_SCHEME_FTP : INTERNET_SCHEME_FTP;
		}

		const portNum = parsed.port
			? Number.parseInt(parsed.port, 10)
			: schemeName === 'https'
				? 443
				: schemeName === 'ftp'
					? 21
					: 80;

		const hostName = parsed.hostname;
		const userName = decodeURIComponent(parsed.username);
		const password = decodeURIComponent(parsed.password);
		const urlPath = parsed.pathname || '/';
		const extraInfo = `${parsed.search}${parsed.hash}`;

		mem.writeU32((componentsPtr + 0x0c) >>> 0, schemeId);
		mem.writeU32((componentsPtr + 0x18) >>> 0, portNum & 0xffff);

		const charWidth = isWide ? 2 : 1;
		const writeComponent = (ptrOff: number, lenOff: number, text: string, searchFrom = 0): void => {
			const bufPtr = mem.readU32((componentsPtr + ptrOff) >>> 0);
			const bufLen = mem.readU32((componentsPtr + lenOff) >>> 0);
			if (bufPtr !== 0 && bufLen > 0) {
				const written = isWide
					? mem.writeWString(bufPtr, text, bufLen)
					: mem.writeCString(bufPtr, text, bufLen);
				mem.writeU32((componentsPtr + lenOff) >>> 0, written);
			} else if (bufPtr === 0 && bufLen !== 0) {
				if (text.length === 0) {
					mem.writeU32((componentsPtr + ptrOff) >>> 0, 0);
					mem.writeU32((componentsPtr + lenOff) >>> 0, 0);
				} else {
					const idx = urlStr.indexOf(text, searchFrom);
					if (idx >= 0) {
						mem.writeU32((componentsPtr + ptrOff) >>> 0, (urlPtr + idx * charWidth) >>> 0);
						mem.writeU32((componentsPtr + lenOff) >>> 0, text.length);
					} else {
						const alloc = isWide ? mem.allocStaticStringW(text) : mem.allocStaticStringA(text);
						mem.writeU32((componentsPtr + ptrOff) >>> 0, alloc);
						mem.writeU32((componentsPtr + lenOff) >>> 0, text.length);
					}
				}
			}
		};

		writeComponent(0x04, 0x08, schemeName, 0);
		const hostStart = urlStr.indexOf('://');
		writeComponent(0x10, 0x14, hostName, hostStart >= 0 ? hostStart + 3 : 0);
		writeComponent(0x1c, 0x20, userName, hostStart >= 0 ? hostStart + 3 : 0);
		writeComponent(0x24, 0x28, password, hostStart >= 0 ? hostStart + 3 : 0);
		const pathStart = hostStart >= 0 ? urlStr.indexOf('/', hostStart + 3) : 0;
		writeComponent(0x2c, 0x30, urlPath, pathStart >= 0 ? pathStart : 0);
		writeComponent(0x34, 0x38, extraInfo, pathStart >= 0 ? pathStart : 0);

		mem.setLastError(0);
		return 1;
	}

	private createSessionHandle(
		userAgent: string,
		accessType: number,
		proxyName: string,
		flags: number,
	): number {
		const handle = this.allocHandleId();
		this.handles.set(handle, {
			kind: 'session',
			handle,
			userAgent,
			accessType,
			proxyName,
			flags,
			options: new Map(),
			timeouts: {
				resolve: 0,
				connect: 60_000,
				send: 30_000,
				receive: 30_000,
			},
		});
		return handle;
	}

	private createConnectHandle(
		sessionHandle: number,
		host: string,
		port: number,
		username: string,
		password: string,
		service: number,
	): number {
		const handle = this.allocHandleId();
		this.handles.set(handle, {
			kind: 'connect',
			handle,
			sessionHandle,
			host,
			port,
			username,
			password,
			service,
			options: new Map(),
		});
		return handle;
	}

	private createRequestHandle(
		connectHandle: number,
		sessionHandle: number,
		method: string,
		objectName: string,
		httpVersion: string,
		isHttps: boolean,
		directUrl: string | null = null,
	): NetRequestHandle {
		const handle = this.allocHandleId();
		const req: NetRequestHandle = {
			kind: 'request',
			handle,
			connectHandle,
			sessionHandle,
			method: method || 'GET',
			directUrl,
			objectName: objectName || '/',
			httpVersion: httpVersion || 'HTTP/1.1',
			isHttps,
			requestHeaders: new Map(),
			requestBodyParts: [],
			expectedBodyLength: 0,
			sent: false,
			received: false,
			responseStatus: 0,
			responseStatusText: '',
			responseHeaders: {},
			responseBody: new Uint8Array(0),
			readOffset: 0,
			options: new Map(),
		};
		this.handles.set(handle, req);
		return req;
	}

	private async dispatchWinHttp(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): Promise<boolean> {
		switch (fn) {
			case 'WinHttpOpen': {
				const agentPtr = readArg(cpu, 0);
				const accessType = readArg(cpu, 1);
				const proxyPtr = readArg(cpu, 2);
				const flags = readArg(cpu, 4);
				const userAgent = this.readString(mem, agentPtr, true);
				const proxyName = this.readString(mem, proxyPtr, true);
				const h = this.createSessionHandle(userAgent, accessType, proxyName, flags);
				mem.setLastError(0);
				returnStdcall(cpu, h, 5);
				return true;
			}

			case 'WinHttpConnect': {
				const hSession = readArg(cpu, 0);
				const serverPtr = readArg(cpu, 1);
				const port = readArg(cpu, 2) & 0xffff;
				const session = this.handles.get(hSession);
				if (!session || session.kind !== 'session') {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const host = this.readString(mem, serverPtr, true);
				if (host.length === 0) {
					mem.setLastError(ERROR_INVALID_PARAMETER);
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const h = this.createConnectHandle(hSession, host, port, '', '', 3);
				mem.setLastError(0);
				returnStdcall(cpu, h, 4);
				return true;
			}

			case 'WinHttpOpenRequest': {
				const hConnect = readArg(cpu, 0);
				const verbPtr = readArg(cpu, 1);
				const objPtr = readArg(cpu, 2);
				const versionPtr = readArg(cpu, 3);
				const referrerPtr = readArg(cpu, 4);
				const acceptTypesPtr = readArg(cpu, 5);
				const flags = readArg(cpu, 6);

				const conn = this.handles.get(hConnect);
				if (!conn || conn.kind !== 'connect') {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0, 7);
					return true;
				}

				const verb = this.readString(mem, verbPtr, true) || 'GET';
				const objName = this.readString(mem, objPtr, true) || '/';
				const httpVersion = this.readString(mem, versionPtr, true) || 'HTTP/1.1';
				const referrer = this.readString(mem, referrerPtr, true);
				const acceptTypes = this.readStringArray(mem, acceptTypesPtr, true);
				const isHttps = (flags & WINHTTP_FLAG_SECURE) !== 0 || conn.port === 443;

				const req = this.createRequestHandle(
					hConnect,
					conn.sessionHandle,
					verb,
					objName,
					httpVersion,
					isHttps,
				);
				if (referrer.length > 0) {
					req.requestHeaders.set('referer', { name: 'Referer', value: referrer });
				}
				if (acceptTypes.length > 0) {
					req.requestHeaders.set('accept', { name: 'Accept', value: acceptTypes.join(', ') });
				}
				mem.setLastError(0);
				returnStdcall(cpu, req.handle, 7);
				return true;
			}

			case 'WinHttpAddRequestHeaders': {
				const hRequest = readArg(cpu, 0);
				const headersPtr = readArg(cpu, 1);
				const headersLen = readArg(cpu, 2);
				const modifiers = readArg(cpu, 3);
				const req = this.handles.get(hRequest);
				if (!req || req.kind !== 'request') {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const raw = this.readString(mem, headersPtr, true, headersLen);
				this.addHeadersToRequest(req, raw, modifiers);
				mem.setLastError(0);
				returnStdcall(cpu, 1, 4);
				return true;
			}

			case 'WinHttpSendRequest': {
				const hRequest = readArg(cpu, 0);
				const headersPtr = readArg(cpu, 1);
				const headersLen = readArg(cpu, 2);
				const optionalPtr = readArg(cpu, 3);
				const optionalLen = readArg(cpu, 4) >>> 0;
				const totalLen = readArg(cpu, 5) >>> 0;
				const req = this.handles.get(hRequest);
				if (!req || req.kind !== 'request') {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0, 7);
					return true;
				}
				if (headersPtr !== 0 && headersLen !== 0) {
					const raw = this.readString(mem, headersPtr, true, headersLen);
					this.addHeadersToRequest(req, raw, WINHTTP_ADDREQ_FLAG_ADD);
				}
				if (optionalPtr !== 0 && optionalLen > 0) {
					req.requestBodyParts.push(mem.readBytes(optionalPtr, optionalLen));
				}
				req.expectedBodyLength = totalLen;
				req.sent = true;

				// Defer network dispatch if caller plans to stream remaining body via WinHttpWriteData
				if (totalLen > optionalLen) {
					mem.setLastError(0);
					returnStdcall(cpu, 1, 7);
					return true;
				}

				const ok = await this.executeRequest(req);
				mem.setLastError(ok ? 0 : ERROR_WINHTTP_CANNOT_CONNECT);
				returnStdcall(cpu, ok ? 1 : 0, 7);
				return true;
			}

			case 'WinHttpWriteData': {
				const hRequest = readArg(cpu, 0);
				const bufPtr = readArg(cpu, 1);
				const bytesToWrite = readArg(cpu, 2) >>> 0;
				const writtenPtr = readArg(cpu, 3);
				const req = this.handles.get(hRequest);
				if (!req || req.kind !== 'request') {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0, 4);
					return true;
				}
				if (bufPtr !== 0 && bytesToWrite > 0) {
					req.requestBodyParts.push(mem.readBytes(bufPtr, bytesToWrite));
				}
				if (writtenPtr !== 0) {
					mem.writeU32(writtenPtr, bytesToWrite);
				}
				mem.setLastError(0);
				returnStdcall(cpu, 1, 4);
				return true;
			}

			case 'WinHttpReceiveResponse': {
				const hRequest = readArg(cpu, 0);
				const req = this.handles.get(hRequest);
				if (!req || req.kind !== 'request') {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0, 2);
					return true;
				}
				if (!req.received) {
					const ok = await this.executeRequest(req);
					if (!ok) {
						mem.setLastError(ERROR_WINHTTP_CANNOT_CONNECT);
						returnStdcall(cpu, 0, 2);
						return true;
					}
				}
				mem.setLastError(0);
				returnStdcall(cpu, 1, 2);
				return true;
			}

			case 'WinHttpQueryHeaders': {
				const hRequest = readArg(cpu, 0);
				const dwInfoLevel = readArg(cpu, 1);
				const namePtr = readArg(cpu, 2);
				const bufPtr = readArg(cpu, 3);
				const bufLenPtr = readArg(cpu, 4);
				const req = this.handles.get(hRequest);
				if (!req || req.kind !== 'request') {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0, 6);
					return true;
				}
				const customName = this.readString(mem, namePtr, true);
				const ok = this.handleQueryHeaders(mem, req, dwInfoLevel, customName, bufPtr, bufLenPtr, true);
				returnStdcall(cpu, ok, 6);
				return true;
			}

			case 'WinHttpQueryDataAvailable': {
				const hRequest = readArg(cpu, 0);
				const availPtr = readArg(cpu, 1);
				const req = this.handles.get(hRequest);
				if (!req || req.kind !== 'request') {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0, 2);
					return true;
				}
				const remaining = Math.max(0, req.responseBody.byteLength - req.readOffset);
				if (availPtr !== 0) {
					mem.writeU32(availPtr, remaining);
				}
				mem.setLastError(0);
				returnStdcall(cpu, 1, 2);
				return true;
			}

			case 'WinHttpReadData': {
				const hRequest = readArg(cpu, 0);
				const bufPtr = readArg(cpu, 1);
				const bytesToRead = readArg(cpu, 2) >>> 0;
				const bytesReadPtr = readArg(cpu, 3);
				const req = this.handles.get(hRequest);
				if (!req || req.kind !== 'request') {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const remaining = Math.max(0, req.responseBody.byteLength - req.readOffset);
				const toCopy = Math.min(bytesToRead, remaining);
				if (toCopy > 0 && bufPtr !== 0) {
					mem.writeBytes(bufPtr, req.responseBody.subarray(req.readOffset, req.readOffset + toCopy));
					req.readOffset += toCopy;
				}
				if (bytesReadPtr !== 0) {
					mem.writeU32(bytesReadPtr, toCopy);
				}
				mem.setLastError(0);
				returnStdcall(cpu, 1, 4);
				return true;
			}

			case 'WinHttpCloseHandle': {
				const hInternet = readArg(cpu, 0);
				const deleted = this.handles.delete(hInternet);
				mem.setLastError(deleted ? 0 : ERROR_INVALID_HANDLE);
				returnStdcall(cpu, deleted ? 1 : 0, 1);
				return true;
			}

			case 'WinHttpCrackUrl': {
				const urlPtr = readArg(cpu, 0);
				const urlLen = readArg(cpu, 1) >>> 0;
				const componentsPtr = readArg(cpu, 3);
				const ok = this.handleCrackUrl(mem, urlPtr, urlLen, componentsPtr, true, true);
				returnStdcall(cpu, ok, 4);
				return true;
			}

			case 'WinHttpSetOption': {
				const hInternet = readArg(cpu, 0);
				const option = readArg(cpu, 1);
				const bufPtr = readArg(cpu, 2);
				const bufLen = readArg(cpu, 3) >>> 0;
				const val = bufPtr !== 0 && bufLen >= 4 ? mem.readU32(bufPtr) : 0;
				if (hInternet === 0) {
					this.globalOptions.set(option, val);
				} else {
					const handle = this.handles.get(hInternet);
					if (!handle) {
						mem.setLastError(ERROR_INVALID_HANDLE);
						returnStdcall(cpu, 0, 4);
						return true;
					}
					handle.options.set(option, val);
				}
				mem.setLastError(0);
				returnStdcall(cpu, 1, 4);
				return true;
			}

			case 'WinHttpSetTimeouts': {
				const hInternet = readArg(cpu, 0);
				const resolve = readArg(cpu, 1) | 0;
				const connect = readArg(cpu, 2) | 0;
				const send = readArg(cpu, 3) | 0;
				const receive = readArg(cpu, 4) | 0;
				const handle = this.handles.get(hInternet);
				if (handle && handle.kind === 'session') {
					handle.timeouts = { resolve, connect, send, receive };
				}
				mem.setLastError(0);
				returnStdcall(cpu, 1, 5);
				return true;
			}

			case 'WinHttpQueryOption': {
				const hInternet = readArg(cpu, 0);
				const option = readArg(cpu, 1);
				const bufPtr = readArg(cpu, 2);
				const bufLenPtr = readArg(cpu, 3);
				if (bufLenPtr === 0) {
					mem.setLastError(ERROR_INVALID_PARAMETER);
					returnStdcall(cpu, 0, 4);
					return true;
				}
				let val = 0;
				if (hInternet === 0) {
					val = this.globalOptions.get(option) ?? 0;
				} else {
					const handle = this.handles.get(hInternet);
					if (!handle) {
						mem.setLastError(ERROR_INVALID_HANDLE);
						returnStdcall(cpu, 0, 4);
						return true;
					}
					val = handle.options.get(option) ?? 0;
				}
				const avail = mem.readU32(bufLenPtr);
				if (bufPtr === 0 || avail < 4) {
					mem.writeU32(bufLenPtr, 4);
					mem.setLastError(ERROR_INSUFFICIENT_BUFFER);
					returnStdcall(cpu, 0, 4);
					return true;
				}
				mem.writeU32(bufPtr, val >>> 0);
				mem.writeU32(bufLenPtr, 4);
				mem.setLastError(0);
				returnStdcall(cpu, 1, 4);
				return true;
			}

			case 'WinHttpGetIEProxyConfigForCurrentUser': {
				const cfgPtr = readArg(cpu, 0);
				if (cfgPtr === 0) {
					mem.setLastError(ERROR_INVALID_PARAMETER);
					returnStdcall(cpu, 0, 1);
					return true;
				}
				mem.zero(cfgPtr, 16);
				mem.setLastError(0);
				returnStdcall(cpu, 1, 1);
				return true;
			}

			case 'WinHttpGetProxyForUrl': {
				const proxyInfoPtr = readArg(cpu, 3);
				if (proxyInfoPtr === 0) {
					mem.setLastError(ERROR_INVALID_PARAMETER);
					returnStdcall(cpu, 0, 4);
					return true;
				}
				mem.writeU32(proxyInfoPtr, WINHTTP_ACCESS_TYPE_NO_PROXY);
				mem.writeU32((proxyInfoPtr + 4) >>> 0, 0);
				mem.writeU32((proxyInfoPtr + 8) >>> 0, 0);
				mem.setLastError(0);
				returnStdcall(cpu, 1, 4);
				return true;
			}

			case 'WinHttpCreateUrl': {
				const compPtr = readArg(cpu, 0);
				const outUrlPtr = readArg(cpu, 2);
				const outLenPtr = readArg(cpu, 3);
				if (compPtr === 0 || outLenPtr === 0) {
					mem.setLastError(ERROR_INVALID_PARAMETER);
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const readComp = (ptrOff: number, lenOff: number): string => {
					const p = mem.readU32((compPtr + ptrOff) >>> 0);
					const l = mem.readU32((compPtr + lenOff) >>> 0);
					if (p === 0) return '';
					return this.readString(mem, p, true, l > 0 ? l : undefined);
				};
				let scheme = readComp(0x04, 0x08);
				if (scheme.length === 0) {
					const nScheme = mem.readU32((compPtr + 0x0c) >>> 0);
					scheme = nScheme === WINHTTP_SCHEME_HTTPS ? 'https' : nScheme === WINHTTP_SCHEME_FTP ? 'ftp' : 'http';
				}
				const host = readComp(0x10, 0x14);
				const port = mem.readU32((compPtr + 0x18) >>> 0) & 0xffff;
				const user = readComp(0x1c, 0x20);
				const pass = readComp(0x24, 0x28);
				const path = readComp(0x2c, 0x30);
				const extra = readComp(0x34, 0x38);

				const defaultPort = scheme === 'https' ? 443 : scheme === 'ftp' ? 21 : 80;
				const auth = user.length > 0 ? `${user}${pass.length > 0 ? `:${pass}` : ''}@` : '';
				const portPart = port !== 0 && port !== defaultPort ? `:${port}` : '';
				const pathPart = path.length > 0 ? (path.startsWith('/') ? path : `/${path}`) : '';
				const built = `${scheme}://${auth}${host}${portPart}${pathPart}${extra}`;

				const availChars = mem.readU32(outLenPtr);
				if (outUrlPtr === 0 || availChars < built.length + 1) {
					mem.writeU32(outLenPtr, built.length + 1);
					mem.setLastError(ERROR_INSUFFICIENT_BUFFER);
					returnStdcall(cpu, 0, 4);
					return true;
				}
				mem.writeWString(outUrlPtr, built, availChars);
				mem.writeU32(outLenPtr, built.length);
				mem.setLastError(0);
				returnStdcall(cpu, 1, 4);
				return true;
			}

			case 'WinHttpCheckPlatform': {
				mem.setLastError(0);
				returnStdcall(cpu, 1, 0);
				return true;
			}

			default:
				return false;
		}
	}

	// the WinInet layer in coverageWininet.ts (cookie jar, URL cache, FTP sessions) hears about
	// each WinInet request: 'send' right before it goes out, 'done' once its response is in, and
	// 'close' when InternetCloseHandle drops any WinInet handle
	static winInetObserver: ((engine: Win32NetEngine, phase: 'send' | 'done' | 'close', handle: number) => void) | null = null;

	// a WinInet handle for coverageWininet.ts (HttpSendRequestEx bodies, InternetSetFilePointer)
	winInetHandle(handle: number): NetHandle | undefined {
		return this.handles.get(handle);
	}

	winInetRequestUrl(handle: number): string {
		const h = this.handles.get(handle);
		return h?.kind === 'request' ? this.buildRequestUrl(h) : '';
	}

	private async dispatchWinInet(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): Promise<boolean> {
		switch (fn) {
			case 'InternetOpenA':
			case 'InternetOpenW': {
				const isWide = fn.endsWith('W');
				const agentPtr = readArg(cpu, 0);
				const accessType = readArg(cpu, 1);
				const proxyPtr = readArg(cpu, 2);
				const flags = readArg(cpu, 4);
				const userAgent = this.readString(mem, agentPtr, isWide);
				const proxyName = this.readString(mem, proxyPtr, isWide);
				const h = this.createSessionHandle(userAgent, accessType, proxyName, flags);
				mem.setLastError(0);
				returnStdcall(cpu, h, 5);
				return true;
			}

			case 'InternetConnectA':
			case 'InternetConnectW': {
				const isWide = fn.endsWith('W');
				const hSession = readArg(cpu, 0);
				const serverPtr = readArg(cpu, 1);
				const port = readArg(cpu, 2) & 0xffff;
				const userPtr = readArg(cpu, 3);
				const passPtr = readArg(cpu, 4);
				const service = readArg(cpu, 5);
				const session = this.handles.get(hSession);
				if (!session || session.kind !== 'session') {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0, 8);
					return true;
				}
				const host = this.readString(mem, serverPtr, isWide);
				if (host.length === 0) {
					mem.setLastError(ERROR_INVALID_PARAMETER);
					returnStdcall(cpu, 0, 8);
					return true;
				}
				const username = this.readString(mem, userPtr, isWide);
				const password = this.readString(mem, passPtr, isWide);
				const h = this.createConnectHandle(hSession, host, port, username, password, service);
				mem.setLastError(0);
				returnStdcall(cpu, h, 8);
				return true;
			}

			case 'InternetOpenUrlA':
			case 'InternetOpenUrlW': {
				const isWide = fn.endsWith('W');
				const hSession = readArg(cpu, 0);
				const urlPtr = readArg(cpu, 1);
				const headersPtr = readArg(cpu, 2);
				const headersLen = readArg(cpu, 3);
				const flags = readArg(cpu, 4);
				const session = this.handles.get(hSession);
				if (!session || session.kind !== 'session') {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0, 6);
					return true;
				}
				const url = this.readString(mem, urlPtr, isWide);
				if (url.length === 0) {
					mem.setLastError(ERROR_WINHTTP_INVALID_URL);
					returnStdcall(cpu, 0, 6);
					return true;
				}
				const isHttps = url.toLowerCase().startsWith('https://') || (flags & WINHTTP_FLAG_SECURE) !== 0;
				const req = this.createRequestHandle(0, hSession, 'GET', '/', 'HTTP/1.1', isHttps, url);
				if (headersPtr !== 0 && headersLen !== 0) {
					const raw = this.readString(mem, headersPtr, isWide, headersLen);
					this.addHeadersToRequest(req, raw, WINHTTP_ADDREQ_FLAG_ADD);
				}
				Win32NetEngine.winInetObserver?.(this, 'send', req.handle);
				const ok = await this.executeRequest(req);
				if (!ok) {
					this.handles.delete(req.handle);
					mem.setLastError(ERROR_WINHTTP_CANNOT_CONNECT);
					returnStdcall(cpu, 0, 6);
					return true;
				}
				Win32NetEngine.winInetObserver?.(this, 'done', req.handle);
				mem.setLastError(0);
				returnStdcall(cpu, req.handle, 6);
				return true;
			}

			case 'HttpOpenRequestA':
			case 'HttpOpenRequestW': {
				const isWide = fn.endsWith('W');
				const hConnect = readArg(cpu, 0);
				const verbPtr = readArg(cpu, 1);
				const objPtr = readArg(cpu, 2);
				const versionPtr = readArg(cpu, 3);
				const referrerPtr = readArg(cpu, 4);
				const acceptTypesPtr = readArg(cpu, 5);
				const flags = readArg(cpu, 6);
				const conn = this.handles.get(hConnect);
				if (!conn || conn.kind !== 'connect') {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0, 8);
					return true;
				}
				const verb = this.readString(mem, verbPtr, isWide) || 'GET';
				const objName = this.readString(mem, objPtr, isWide) || '/';
				const httpVersion = this.readString(mem, versionPtr, isWide) || 'HTTP/1.1';
				const referrer = this.readString(mem, referrerPtr, isWide);
				const acceptTypes = this.readStringArray(mem, acceptTypesPtr, isWide);
				const isHttps = (flags & WINHTTP_FLAG_SECURE) !== 0 || conn.port === 443;

				const req = this.createRequestHandle(
					hConnect,
					conn.sessionHandle,
					verb,
					objName,
					httpVersion,
					isHttps,
				);
				if (referrer.length > 0) {
					req.requestHeaders.set('referer', { name: 'Referer', value: referrer });
				}
				if (acceptTypes.length > 0) {
					req.requestHeaders.set('accept', { name: 'Accept', value: acceptTypes.join(', ') });
				}
				mem.setLastError(0);
				returnStdcall(cpu, req.handle, 8);
				return true;
			}

			case 'HttpAddRequestHeadersA':
			case 'HttpAddRequestHeadersW': {
				const isWide = fn.endsWith('W');
				const hRequest = readArg(cpu, 0);
				const headersPtr = readArg(cpu, 1);
				const headersLen = readArg(cpu, 2);
				const modifiers = readArg(cpu, 3);
				const req = this.handles.get(hRequest);
				if (!req || req.kind !== 'request') {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const raw = this.readString(mem, headersPtr, isWide, headersLen);
				this.addHeadersToRequest(req, raw, modifiers);
				mem.setLastError(0);
				returnStdcall(cpu, 1, 4);
				return true;
			}

			case 'HttpSendRequestA':
			case 'HttpSendRequestW': {
				const isWide = fn.endsWith('W');
				const hRequest = readArg(cpu, 0);
				const headersPtr = readArg(cpu, 1);
				const headersLen = readArg(cpu, 2);
				const optionalPtr = readArg(cpu, 3);
				const optionalLen = readArg(cpu, 4) >>> 0;
				const req = this.handles.get(hRequest);
				if (!req || req.kind !== 'request') {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0, 5);
					return true;
				}
				if (headersPtr !== 0 && headersLen !== 0) {
					const raw = this.readString(mem, headersPtr, isWide, headersLen);
					this.addHeadersToRequest(req, raw, WINHTTP_ADDREQ_FLAG_ADD);
				}
				if (optionalPtr !== 0 && optionalLen > 0) {
					req.requestBodyParts.push(mem.readBytes(optionalPtr, optionalLen));
				}
				Win32NetEngine.winInetObserver?.(this, 'send', req.handle);
				const ok = await this.executeRequest(req);
				if (ok) Win32NetEngine.winInetObserver?.(this, 'done', req.handle);
				mem.setLastError(ok ? 0 : ERROR_WINHTTP_CANNOT_CONNECT);
				returnStdcall(cpu, ok ? 1 : 0, 5);
				return true;
			}

			case 'HttpQueryInfoA':
			case 'HttpQueryInfoW': {
				const isWide = fn.endsWith('W');
				const hRequest = readArg(cpu, 0);
				const dwInfoLevel = readArg(cpu, 1);
				const bufPtr = readArg(cpu, 2);
				const bufLenPtr = readArg(cpu, 3);
				const req = this.handles.get(hRequest);
				if (!req || req.kind !== 'request') {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0, 5);
					return true;
				}
				const customName =
					(dwInfoLevel & 0xffff) === WINHTTP_QUERY_CUSTOM
						? this.readString(mem, bufPtr, isWide)
						: '';
				const ok = this.handleQueryHeaders(mem, req, dwInfoLevel, customName, bufPtr, bufLenPtr, isWide);
				returnStdcall(cpu, ok, 5);
				return true;
			}

			case 'InternetReadFile': {
				const hFile = readArg(cpu, 0);
				const bufPtr = readArg(cpu, 1);
				const bytesToRead = readArg(cpu, 2) >>> 0;
				const bytesReadPtr = readArg(cpu, 3);
				const req = this.handles.get(hFile);
				if (!req || req.kind !== 'request') {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const remaining = Math.max(0, req.responseBody.byteLength - req.readOffset);
				const toCopy = Math.min(bytesToRead, remaining);
				if (toCopy > 0 && bufPtr !== 0) {
					mem.writeBytes(bufPtr, req.responseBody.subarray(req.readOffset, req.readOffset + toCopy));
					req.readOffset += toCopy;
				}
				if (bytesReadPtr !== 0) {
					mem.writeU32(bytesReadPtr, toCopy);
				}
				mem.setLastError(0);
				returnStdcall(cpu, 1, 4);
				return true;
			}

			case 'InternetQueryDataAvailable': {
				const hFile = readArg(cpu, 0);
				const availPtr = readArg(cpu, 1);
				const req = this.handles.get(hFile);
				if (!req || req.kind !== 'request') {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const remaining = Math.max(0, req.responseBody.byteLength - req.readOffset);
				if (availPtr !== 0) {
					mem.writeU32(availPtr, remaining);
				}
				mem.setLastError(0);
				returnStdcall(cpu, 1, 4);
				return true;
			}

			case 'InternetCloseHandle': {
				const hInternet = readArg(cpu, 0);
				if (this.handles.has(hInternet)) Win32NetEngine.winInetObserver?.(this, 'close', hInternet);
				const deleted = this.handles.delete(hInternet);
				mem.setLastError(deleted ? 0 : ERROR_INVALID_HANDLE);
				returnStdcall(cpu, deleted ? 1 : 0, 1);
				return true;
			}

			case 'InternetCrackUrlA':
			case 'InternetCrackUrlW': {
				const isWide = fn.endsWith('W');
				const urlPtr = readArg(cpu, 0);
				const urlLen = readArg(cpu, 1) >>> 0;
				const componentsPtr = readArg(cpu, 3);
				const ok = this.handleCrackUrl(mem, urlPtr, urlLen, componentsPtr, isWide, false);
				returnStdcall(cpu, ok, 4);
				return true;
			}

			case 'InternetQueryOptionA':
			case 'InternetQueryOptionW': {
				const hInternet = readArg(cpu, 0);
				const option = readArg(cpu, 1);
				const bufPtr = readArg(cpu, 2);
				const bufLenPtr = readArg(cpu, 3);
				if (bufLenPtr === 0) {
					mem.setLastError(ERROR_INVALID_PARAMETER);
					returnStdcall(cpu, 0, 4);
					return true;
				}
				let val = 0;
				if (hInternet === 0) {
					val = this.globalOptions.get(option) ?? 0;
				} else {
					const handle = this.handles.get(hInternet);
					if (!handle) {
						mem.setLastError(ERROR_INVALID_HANDLE);
						returnStdcall(cpu, 0, 4);
						return true;
					}
					val = handle.options.get(option) ?? 0;
				}
				const avail = mem.readU32(bufLenPtr);
				if (bufPtr === 0 || avail < 4) {
					mem.writeU32(bufLenPtr, 4);
					mem.setLastError(ERROR_INSUFFICIENT_BUFFER);
					returnStdcall(cpu, 0, 4);
					return true;
				}
				mem.writeU32(bufPtr, val >>> 0);
				mem.writeU32(bufLenPtr, 4);
				mem.setLastError(0);
				returnStdcall(cpu, 1, 4);
				return true;
			}

			case 'InternetSetOptionA':
			case 'InternetSetOptionW': {
				const hInternet = readArg(cpu, 0);
				const option = readArg(cpu, 1);
				const bufPtr = readArg(cpu, 2);
				const bufLen = readArg(cpu, 3) >>> 0;
				const val = bufPtr !== 0 && bufLen >= 4 ? mem.readU32(bufPtr) : 0;
				if (hInternet === 0) {
					this.globalOptions.set(option, val);
				} else {
					const handle = this.handles.get(hInternet);
					if (!handle) {
						mem.setLastError(ERROR_INVALID_HANDLE);
						returnStdcall(cpu, 0, 4);
						return true;
					}
					handle.options.set(option, val);
				}
				mem.setLastError(0);
				returnStdcall(cpu, 1, 4);
				return true;
			}

			case 'InternetGetConnectedState': {
				const flagsPtr = readArg(cpu, 0);
				if (flagsPtr !== 0) {
					mem.writeU32(flagsPtr, INTERNET_CONNECTION_LAN);
				}
				mem.setLastError(0);
				returnStdcall(cpu, 1, 2);
				return true;
			}

			case 'InternetAttemptConnect': {
				mem.setLastError(0);
				returnStdcall(cpu, ERROR_SUCCESS, 1);
				return true;
			}

			default:
				return false;
		}
	}

	private resolveHostToNetIp(name: string): number {
		const trimmed = name.trim();
		if (trimmed.length === 0 || trimmed.toLowerCase() === 'localhost' || trimmed.toLowerCase() === this.hostname) {
			return parseIpv4ToNetOrder('127.0.0.1')!;
		}
		const literal = parseIpv4ToNetOrder(trimmed);
		if (literal !== null) {
			return literal;
		}
		const key = trimmed.toLowerCase();
		const existing = this.hostToIp.get(key);
		if (existing !== undefined) {
			return existing;
		}
		// Assign deterministic synthetic IP in 10.200.x.y so connect() can recover the hostname
		const idx = this.nextVirtualIpCounter++;
		const c = (idx >>> 8) & 0xff;
		const d = idx & 0xff;
		const ip = (10 | (200 << 8) | (c << 16) | (d << 24)) >>> 0;
		this.hostToIp.set(key, ip);
		this.ipToHost.set(ip, trimmed);
		return ip;
	}

	private parseServicePort(service: string): number {
		const trimmed = service.trim().toLowerCase();
		if (trimmed === 'http') return 80;
		if (trimmed === 'https') return 443;
		if (trimmed === 'ftp') return 21;
		const n = Number.parseInt(trimmed, 10);
		return Number.isNaN(n) ? 0 : n & 0xffff;
	}

	private async tryBridgeHttpSocket(sock: GuestSocket): Promise<void> {
		const raw = new TextDecoder('latin1').decode(sock.sendBuf);
		const headerEnd = raw.indexOf('\r\n\r\n');
		if (headerEnd < 0) return;

		const headText = raw.slice(0, headerEnd);
		const lines = headText.split('\r\n');
		if (lines.length === 0) return;

		const reqLine = /^(GET|POST|HEAD|PUT|DELETE|PATCH|OPTIONS)\s+(\S+)\s+HTTP\/\d\.\d$/i.exec(lines[0]);
		if (!reqLine) return;

		const method = reqLine[1].toUpperCase();
		const target = reqLine[2];
		const headers: Record<string, string> = {};
		let contentLength = 0;
		let hostHeader = sock.remoteHost;

		for (let i = 1; i < lines.length; i++) {
			const colon = lines[i].indexOf(':');
			if (colon <= 0) continue;
			const k = lines[i].slice(0, colon).trim();
			const v = lines[i].slice(colon + 1).trim();
			headers[k] = v;
			if (k.toLowerCase() === 'host') hostHeader = v;
			if (k.toLowerCase() === 'content-length') {
				const parsed = Number.parseInt(v, 10);
				if (!Number.isNaN(parsed) && parsed > 0) contentLength = parsed;
			}
		}

		const bodyStart = headerEnd + 4;
		if (sock.sendBuf.byteLength < bodyStart + contentLength) {
			return;
		}

		const body = sock.sendBuf.slice(bodyStart, bodyStart + contentLength);
		sock.sendBuf = sock.sendBuf.slice(bodyStart + contentLength);

		const scheme = sock.remotePort === 443 ? 'https' : 'http';
		const url = target.startsWith('http://') || target.startsWith('https://')
			? target
			: `${scheme}://${hostHeader}${target.startsWith('/') ? target : `/${target}`}`;

		try {
			const res = await this.transport.fetch(url, {
				method,
				headers,
				body: body.byteLength > 0 ? body : undefined,
			});
			const resLines: string[] = [`HTTP/1.1 ${res.status} ${res.statusText || defaultStatusText(res.status)}`];
			let hasContentLength = false;
			for (const [k, v] of Object.entries(res.headers)) {
				if (k.toLowerCase() === 'content-length') hasContentLength = true;
				resLines.push(`${k}: ${v}`);
			}
			if (!hasContentLength) {
				resLines.push(`Content-Length: ${res.body.byteLength}`);
			}
			const headBytes = new TextEncoder().encode(`${resLines.join('\r\n')}\r\n\r\n`);
			sock.recvBuf = concatUint8Arrays([sock.recvBuf.slice(sock.recvOffset), headBytes, res.body]);
			sock.recvOffset = 0;
			if (sock.eventHandle !== 0 && (sock.eventMask & FD_READ) !== 0) {
				const ev = this.wsaEvents.get(sock.eventHandle);
				if (ev) ev.signaled = true;
			}
		} catch {
			// Leave recvBuf unchanged so recv reports EOF
		}
	}

	private static readonly WS2_ORDINALS: Record<string, string> = {
		'Ordinal#1': 'accept',
		'Ordinal#2': 'bind',
		'Ordinal#3': 'closesocket',
		'Ordinal#4': 'connect',
		'Ordinal#5': 'getpeername',
		'Ordinal#6': 'getsockname',
		'Ordinal#7': 'getsockopt',
		'Ordinal#8': 'htonl',
		'Ordinal#9': 'htons',
		'Ordinal#10': 'ioctlsocket',
		'Ordinal#11': 'inet_addr',
		'Ordinal#12': 'inet_ntoa',
		'Ordinal#13': 'listen',
		'Ordinal#14': 'ntohl',
		'Ordinal#15': 'ntohs',
		'Ordinal#16': 'recv',
		'Ordinal#17': 'recvfrom',
		'Ordinal#18': 'select',
		'Ordinal#19': 'send',
		'Ordinal#20': 'sendto',
		'Ordinal#21': 'setsockopt',
		'Ordinal#22': 'shutdown',
		'Ordinal#23': 'socket',
		'Ordinal#51': 'gethostbyaddr',
		'Ordinal#52': 'gethostbyname',
		'Ordinal#55': 'getservbyname',
		'Ordinal#56': 'getservbyport',
		'Ordinal#57': 'gethostname',
		'Ordinal#101': 'WSAAsyncSelect',
		'Ordinal#111': 'WSAGetLastError',
		'Ordinal#112': 'WSASetLastError',
		'Ordinal#115': 'WSAStartup',
		'Ordinal#116': 'WSACleanup',
		'Ordinal#151': '__WSAFDIsSet',
	};

	private async dispatchWinsock(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): Promise<boolean> {
		const resolvedFn = Win32NetEngine.WS2_ORDINALS[fn] ?? fn;
		switch (resolvedFn) {
			case 'WSAStartup': {
				const wVersionRequested = readArg(cpu, 0) & 0xffff;
				const lpWSAData = readArg(cpu, 1);
				if (lpWSAData !== 0) {
					mem.zero(lpWSAData, 400);
					mem.writeU16(lpWSAData, wVersionRequested || 0x0202);
					mem.writeU16((lpWSAData + 2) >>> 0, 0x0202);
					mem.writeCString((lpWSAData + 4) >>> 0, 'vibeOS WinSock 2.2', 256);
					mem.writeCString((lpWSAData + 261) >>> 0, 'Running', 128);
					mem.writeU16((lpWSAData + 390) >>> 0, 32767);
					mem.writeU16((lpWSAData + 392) >>> 0, 65467);
					mem.writeU32((lpWSAData + 396) >>> 0, 0);
				}
				this.wsaRefCount++;
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 2);
				return true;
			}

			case 'WSACleanup': {
				if (this.wsaRefCount > 0) this.wsaRefCount--;
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 0);
				return true;
			}

			case 'WSAGetLastError': {
				returnStdcall(cpu, this.wsaLastError, 0);
				return true;
			}

			case 'WSASetLastError': {
				this.wsaLastError = readArg(cpu, 0) | 0;
				returnStdcall(cpu, 0, 1);
				return true;
			}

			case 'htons':
			case 'ntohs': {
				const v = readArg(cpu, 0);
				returnStdcall(cpu, swap16(v), 1);
				return true;
			}

			case 'htonl':
			case 'ntohl': {
				const v = readArg(cpu, 0);
				returnStdcall(cpu, swap32(v), 1);
				return true;
			}

			case 'inet_addr': {
				const cp = readArg(cpu, 0);
				const text = mem.readCString(cp);
				const ip = parseIpv4ToNetOrder(text);
				returnStdcall(cpu, ip === null ? 0xffff_ffff : ip, 1);
				return true;
			}

			case 'inet_ntoa': {
				const inAddr = readArg(cpu, 0) >>> 0;
				if (this.inetNtoaBufAddr === 0) {
					this.inetNtoaBufAddr = mem.heapAlloc(32, true);
				}
				mem.writeCString(this.inetNtoaBufAddr, formatNetOrderIpv4(inAddr), 32);
				returnStdcall(cpu, this.inetNtoaBufAddr, 1);
				return true;
			}

			case 'socket': {
				const af = readArg(cpu, 0) | 0;
				const type = readArg(cpu, 1) | 0;
				const protocol = readArg(cpu, 2) | 0;
				const handle = this.nextSocketHandle;
				this.nextSocketHandle = (this.nextSocketHandle + 4) >>> 0;
				this.sockets.set(handle, {
					handle,
					af,
					type,
					protocol,
					nonBlocking: false,
					connected: false,
					remoteHost: '',
					remoteIp: 0,
					remotePort: 0,
					localIp: parseIpv4ToNetOrder(VIBE_ADAPTER_IPV4)!,
					localPort: 49152 + ((handle >>> 2) & 0x3fff),
					shutdownRecv: false,
					shutdownSend: false,
					eventHandle: 0,
					eventMask: 0,
					connectEventPending: false,
					options: new Map(),
					sendBuf: new Uint8Array(0),
					recvBuf: new Uint8Array(0),
					recvOffset: 0,
				});
				this.wsaLastError = 0;
				returnStdcall(cpu, handle, 3);
				return true;
			}

			case 'connect': {
				const s = readArg(cpu, 0);
				const namePtr = readArg(cpu, 1);
				const namelen = readArg(cpu, 2) | 0;
				const sock = this.sockets.get(s);
				if (!sock) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, SOCKET_ERROR, 3);
					return true;
				}
				if (namePtr === 0 || namelen < 8) {
					this.wsaLastError = WSAEINVAL;
					returnStdcall(cpu, SOCKET_ERROR, 3);
					return true;
				}
				const netPort = mem.readU16((namePtr + 2) >>> 0);
				const netIp = mem.readU32((namePtr + 4) >>> 0);
				sock.remotePort = swap16(netPort);
				sock.remoteIp = netIp;
				sock.remoteHost = this.ipToHost.get(netIp) ?? formatNetOrderIpv4(netIp);
				const opener = this.streamOpener();
				const isLoopback = (netIp & 0xff) === 127;
				if (opener && sock.type === SOCK_STREAM && !isLoopback) {
					// the relay resolves the name; the synthetic address only carried it here
					sock.stream?.close();
					const stream = opener(sock.remoteHost, sock.remotePort, 'tcp');
					sock.stream = stream;
					stream.onReadable = () => this.signalSocketEvent(sock);
				}
				sock.connected = true;
				sock.connectEventPending = true;
				if (sock.eventHandle !== 0) {
					const ev = this.wsaEvents.get(sock.eventHandle);
					if (ev && (sock.eventMask & (FD_CONNECT | FD_WRITE)) !== 0) {
						ev.signaled = true;
					}
				}
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'send': {
				const s = readArg(cpu, 0);
				const bufPtr = readArg(cpu, 1);
				const len = readArg(cpu, 2) | 0;
				const sock = this.sockets.get(s);
				if (!sock) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, SOCKET_ERROR, 4);
					return true;
				}
				if (len <= 0 || bufPtr === 0) {
					this.wsaLastError = 0;
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const chunk = mem.readBytes(bufPtr, len);
				const dgramOpener = sock.type === SOCK_DGRAM ? this.streamOpener() : null;
				if (dgramOpener && sock.remoteHost && sock.remotePort !== 0) {
					this.udpStreamFor(sock, dgramOpener, sock.remoteHost, sock.remotePort).send(chunk);
					this.wsaLastError = 0;
					returnStdcall(cpu, len, 4);
					return true;
				}
				if (sock.stream) {
					const err = this.streamErrorFor(sock);
					if (sock.stream.closed && err !== 0) {
						this.wsaLastError = err;
						returnStdcall(cpu, SOCKET_ERROR, 4);
						return true;
					}
					sock.stream.send(chunk);
					this.wsaLastError = 0;
					returnStdcall(cpu, len, 4);
					return true;
				}
				sock.sendBuf = concatUint8Arrays([sock.sendBuf, chunk]);
				await this.tryBridgeHttpSocket(sock);
				this.wsaLastError = 0;
				returnStdcall(cpu, len, 4);
				return true;
			}

			case 'recv': {
				const s = readArg(cpu, 0);
				const bufPtr = readArg(cpu, 1);
				const len = readArg(cpu, 2) | 0;
				const flags = readArg(cpu, 3);
				const sock = this.sockets.get(s);
				if (!sock) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, SOCKET_ERROR, 4);
					return true;
				}
				if (sock.stream) {
					this.pullStream(sock);
					if (sock.recvOffset >= sock.recvBuf.byteLength && !sock.stream.closed) {
						if (sock.nonBlocking) {
							this.wsaLastError = WSAEWOULDBLOCK;
							returnStdcall(cpu, SOCKET_ERROR, 4);
							return true;
						}
						await sock.stream.waitReadable();
						this.pullStream(sock);
					}
					const err = this.streamErrorFor(sock);
					if (sock.recvOffset >= sock.recvBuf.byteLength && err !== 0) {
						this.wsaLastError = err;
						returnStdcall(cpu, SOCKET_ERROR, 4);
						return true;
					}
				}
				const remaining = Math.max(0, sock.recvBuf.byteLength - sock.recvOffset);
				if (remaining === 0) {
					if (sock.nonBlocking && sock.recvBuf.byteLength === 0 && !sock.stream) {
						this.wsaLastError = WSAEWOULDBLOCK;
						returnStdcall(cpu, SOCKET_ERROR, 4);
						return true;
					}
					this.wsaLastError = 0;
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const toCopy = Math.min(Math.max(0, len), remaining);
				if (toCopy > 0 && bufPtr !== 0) {
					mem.writeBytes(bufPtr, sock.recvBuf.subarray(sock.recvOffset, sock.recvOffset + toCopy));
					if ((flags & MSG_PEEK) === 0) {
						sock.recvOffset += toCopy;
					}
				}
				this.wsaLastError = 0;
				returnStdcall(cpu, toCopy, 4);
				return true;
			}

			case 'sendto': {
				const sock = this.sockets.get(readArg(cpu, 0));
				const bufPtr = readArg(cpu, 1);
				const len = readArg(cpu, 2) | 0;
				const toPtr = readArg(cpu, 4);
				const opener = this.streamOpener();
				if (!sock) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, SOCKET_ERROR, 6);
					return true;
				}
				if (sock.type !== SOCK_DGRAM || !opener) {
					this.wsaLastError = WSAEOPNOTSUPP;
					returnStdcall(cpu, SOCKET_ERROR, 6);
					return true;
				}
				let host = sock.remoteHost;
				let port = sock.remotePort;
				if (toPtr !== 0) {
					const netIp = mem.readU32((toPtr + 4) >>> 0);
					port = swap16(mem.readU16((toPtr + 2) >>> 0));
					host = this.ipToHost.get(netIp) ?? formatNetOrderIpv4(netIp);
				}
				if (!host || port === 0) {
					this.wsaLastError = WSAENOTCONN;
					returnStdcall(cpu, SOCKET_ERROR, 6);
					return true;
				}
				this.udpStreamFor(sock, opener, host, port).send(len > 0 && bufPtr !== 0 ? mem.readBytes(bufPtr, len) : new Uint8Array(0));
				this.wsaLastError = 0;
				returnStdcall(cpu, Math.max(0, len), 6);
				return true;
			}

			case 'recvfrom': {
				const sock = this.sockets.get(readArg(cpu, 0));
				const bufPtr = readArg(cpu, 1);
				const len = readArg(cpu, 2) | 0;
				const flags = readArg(cpu, 3);
				const fromPtr = readArg(cpu, 4);
				const fromLenPtr = readArg(cpu, 5);
				if (!sock) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, SOCKET_ERROR, 6);
					return true;
				}
				const pick = (): WinNetStream | null => {
					for (const u of sock.udpStreams?.values() ?? []) if (u.available > 0) return u;
					return null;
				};
				let src = pick();
				if (!src && !sock.nonBlocking && sock.udpStreams && sock.udpStreams.size > 0) {
					await this.waitAnyStream([sock], -1);
					src = pick();
				}
				if (!src) {
					this.wsaLastError = WSAEWOULDBLOCK;
					returnStdcall(cpu, SOCKET_ERROR, 6);
					return true;
				}
				const dgram = src.read(Math.max(0, len), (flags & MSG_PEEK) !== 0) ?? new Uint8Array(0);
				if (bufPtr !== 0 && dgram.byteLength > 0) mem.writeBytes(bufPtr, dgram);
				if (fromPtr !== 0 && (fromLenPtr === 0 || mem.readU32(fromLenPtr) >= 16)) {
					mem.writeU16(fromPtr, AF_INET);
					mem.writeU16((fromPtr + 2) >>> 0, swap16(src.port));
					mem.writeU32((fromPtr + 4) >>> 0, this.resolveHostToNetIp(src.host));
					mem.writeU32((fromPtr + 8) >>> 0, 0);
					mem.writeU32((fromPtr + 12) >>> 0, 0);
					if (fromLenPtr !== 0) mem.writeU32(fromLenPtr, 16);
				}
				this.wsaLastError = 0;
				returnStdcall(cpu, dgram.byteLength, 6);
				return true;
			}

			case 'closesocket': {
				const s = readArg(cpu, 0);
				const closing = this.sockets.get(s);
				closing?.stream?.close();
				if (closing?.udpStreams) for (const u of closing.udpStreams.values()) u.close();
				const existed = this.sockets.delete(s);
				if (!existed) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, SOCKET_ERROR, 1);
					return true;
				}
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 1);
				return true;
			}

			case 'setsockopt': {
				const s = readArg(cpu, 0);
				const level = readArg(cpu, 1);
				const optname = readArg(cpu, 2);
				const optval = readArg(cpu, 3);
				const optlen = readArg(cpu, 4) | 0;
				const sock = this.sockets.get(s);
				if (!sock) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, SOCKET_ERROR, 5);
					return true;
				}
				if (optval !== 0 && optlen > 0) {
					sock.options.set(`${level}:${optname}`, mem.readBytes(optval, optlen));
				}
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 5);
				return true;
			}

			case 'getsockopt': {
				const s = readArg(cpu, 0);
				const level = readArg(cpu, 1);
				const optname = readArg(cpu, 2);
				const optval = readArg(cpu, 3);
				const optlenPtr = readArg(cpu, 4);
				const sock = this.sockets.get(s);
				if (!sock) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, SOCKET_ERROR, 5);
					return true;
				}
				if (optval !== 0 && optlenPtr !== 0) {
					const maxLen = mem.readU32(optlenPtr);
					const stored = sock.options.get(`${level}:${optname}`);
					if (stored) {
						const copyLen = Math.min(maxLen, stored.byteLength);
						mem.writeBytes(optval, stored.subarray(0, copyLen));
						mem.writeU32(optlenPtr, copyLen);
					} else if (maxLen >= 4) {
						mem.writeU32(optval, 0);
						mem.writeU32(optlenPtr, 4);
					}
				}
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 5);
				return true;
			}

			case 'ioctlsocket': {
				const s = readArg(cpu, 0);
				const cmd = readArg(cpu, 1) >>> 0;
				const argp = readArg(cpu, 2);
				const sock = this.sockets.get(s);
				if (!sock) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, SOCKET_ERROR, 3);
					return true;
				}
				if (cmd === FIONBIO && argp !== 0) {
					sock.nonBlocking = mem.readU32(argp) !== 0;
				} else if (cmd === FIONREAD && argp !== 0) {
					this.pullStream(sock);
					const avail = Math.max(0, sock.recvBuf.byteLength - sock.recvOffset);
					mem.writeU32(argp, avail);
				}
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'select': {
				const readfds = readArg(cpu, 1);
				const writefds = readArg(cpu, 2);
				const exceptfds = readArg(cpu, 3);
				const timeoutPtr = readArg(cpu, 4);
				let ready = 0;

				if (readfds !== 0) {
					const count = Math.min(64, mem.readU32(readfds));
					const fds: number[] = [];
					for (let i = 0; i < count; i++) fds.push(mem.readU32((readfds + 4 + i * 4) >>> 0));
					const readable = (fd: number): boolean => {
						const sock = this.sockets.get(fd);
						if (!sock) return false;
						if (sock.stream) {
							this.pullStream(sock);
							return sock.recvOffset < sock.recvBuf.byteLength || sock.shutdownRecv;
						}
						if (sock.udpStreams) {
							for (const u of sock.udpStreams.values()) if (u.available > 0) return true;
							return false;
						}
						return sock.recvOffset < sock.recvBuf.byteLength || !sock.nonBlocking;
					};
					let kept = fds.filter(readable);
					if (kept.length === 0 && writefds === 0) {
						const timeoutMs = timeoutPtr === 0
							? -1
							: mem.readU32(timeoutPtr) * 1000 + Math.floor(mem.readU32((timeoutPtr + 4) >>> 0) / 1000);
						const socks = fds.map((fd) => this.sockets.get(fd)).filter((s): s is GuestSocket => s !== undefined);
						await this.waitAnyStream(socks, timeoutMs);
						kept = fds.filter(readable);
					}
					mem.writeU32(readfds, kept.length);
					for (let i = 0; i < kept.length; i++) {
						mem.writeU32((readfds + 4 + i * 4) >>> 0, kept[i]);
					}
					ready += kept.length;
				}

				if (writefds !== 0) {
					const count = Math.min(64, mem.readU32(writefds));
					const kept: number[] = [];
					for (let i = 0; i < count; i++) {
						const fd = mem.readU32((writefds + 4 + i * 4) >>> 0);
						if (this.sockets.has(fd)) kept.push(fd);
					}
					mem.writeU32(writefds, kept.length);
					for (let i = 0; i < kept.length; i++) {
						mem.writeU32((writefds + 4 + i * 4) >>> 0, kept[i]);
					}
					ready += kept.length;
				}

				if (exceptfds !== 0) {
					mem.writeU32(exceptfds, 0);
				}

				this.wsaLastError = 0;
				returnStdcall(cpu, ready, 5);
				return true;
			}

			case 'gethostname': {
				const namePtr = readArg(cpu, 0);
				const namelen = readArg(cpu, 1) | 0;
				if (namePtr === 0 || namelen <= this.hostname.length) {
					this.wsaLastError = WSAEFAULT;
					returnStdcall(cpu, SOCKET_ERROR, 2);
					return true;
				}
				mem.writeCString(namePtr, this.hostname, namelen);
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 2);
				return true;
			}

			case 'gethostbyname': {
				const namePtr = readArg(cpu, 0);
				const name = namePtr !== 0 ? mem.readCString(namePtr) : this.hostname;
				const ip = this.resolveHostToNetIp(name);

				if (this.hostentBufAddr === 0) {
					// Layout: 16B hostent + 8B addrList + 4B aliases + 4B ip + 256B name
					this.hostentBufAddr = mem.heapAlloc(320, true);
				}
				const base = this.hostentBufAddr;
				const addrListPtr = (base + 16) >>> 0;
				const aliasesPtr = (base + 24) >>> 0;
				const ipPtr = (base + 28) >>> 0;
				const hostNamePtr = (base + 32) >>> 0;

				mem.writeCString(hostNamePtr, name || this.hostname, 256);
				mem.writeU32(ipPtr, ip);
				mem.writeU32(addrListPtr, ipPtr);
				mem.writeU32((addrListPtr + 4) >>> 0, 0);
				mem.writeU32(aliasesPtr, 0);

				mem.writeU32((base + 0) >>> 0, hostNamePtr); // h_name
				mem.writeU32((base + 4) >>> 0, aliasesPtr); // h_aliases
				mem.writeU16((base + 8) >>> 0, AF_INET); // h_addrtype
				mem.writeU16((base + 10) >>> 0, 4); // h_length
				mem.writeU32((base + 12) >>> 0, addrListPtr); // h_addr_list

				this.wsaLastError = 0;
				returnStdcall(cpu, base, 1);
				return true;
			}

			case 'getaddrinfo':
			case 'GetAddrInfoW': {
				const isWide = fn === 'GetAddrInfoW';
				const nodePtr = readArg(cpu, 0);
				const servicePtr = readArg(cpu, 1);
				const hintsPtr = readArg(cpu, 2);
				const resultPtr = readArg(cpu, 3);
				if (resultPtr === 0) {
					this.wsaLastError = WSAEINVAL;
					returnStdcall(cpu, WSAEINVAL, 4);
					return true;
				}
				const node = nodePtr !== 0 ? this.readString(mem, nodePtr, isWide) : '';
				const service = servicePtr !== 0 ? this.readString(mem, servicePtr, isWide) : '';
				if (node.length === 0 && service.length === 0) {
					this.wsaLastError = WSAHOST_NOT_FOUND;
					returnStdcall(cpu, WSAHOST_NOT_FOUND, 4);
					return true;
				}

				const hintFamily = hintsPtr !== 0 ? mem.readU32((hintsPtr + 4) >>> 0) : 0;
				const socktype = hintsPtr !== 0 ? mem.readU32((hintsPtr + 8) >>> 0) || SOCK_STREAM : SOCK_STREAM;
				const protocol = hintsPtr !== 0 ? mem.readU32((hintsPtr + 12) >>> 0) || IPPROTO_TCP : IPPROTO_TCP;
				const port = this.parseServicePort(service);

				const ipv6Bytes = parseIpv6ToBytes(node);
				const useIpv6 = ipv6Bytes !== null || hintFamily === AF_INET6;
				const family = useIpv6 ? AF_INET6 : AF_INET;
				const sockaddrLen = useIpv6 ? 28 : 16;

				const structAddr = mem.heapAlloc(32, true);
				const sockaddrAddr = mem.heapAlloc(sockaddrLen, true);
				const canonName = node || this.hostname;
				const canonAddr = isWide
					? mem.heapAlloc((canonName.length + 1) * 2, true)
					: mem.heapAlloc(canonName.length + 1, true);
				if (isWide) {
					mem.writeWString(canonAddr, canonName);
				} else {
					mem.writeCString(canonAddr, canonName);
				}

				if (useIpv6) {
					// sockaddr_in6 (28 bytes)
					mem.writeU16((sockaddrAddr + 0) >>> 0, AF_INET6);
					mem.writeU16((sockaddrAddr + 2) >>> 0, swap16(port));
					if (ipv6Bytes) {
						mem.writeBytes((sockaddrAddr + 8) >>> 0, ipv6Bytes);
					} else {
						// ::1 for localhost, or IPv4-mapped ::ffff:a.b.c.d
						const ip = this.resolveHostToNetIp(node);
						if (ip === parseIpv4ToNetOrder('127.0.0.1')) {
							mem.writeU8((sockaddrAddr + 23) >>> 0, 1);
						} else {
							mem.writeU8((sockaddrAddr + 18) >>> 0, 0xff);
							mem.writeU8((sockaddrAddr + 19) >>> 0, 0xff);
							mem.writeU32((sockaddrAddr + 20) >>> 0, ip);
						}
					}
				} else {
					const ip = this.resolveHostToNetIp(node);
					mem.writeU16((sockaddrAddr + 0) >>> 0, AF_INET);
					mem.writeU16((sockaddrAddr + 2) >>> 0, swap16(port));
					mem.writeU32((sockaddrAddr + 4) >>> 0, ip);
				}

				// ADDRINFOA / ADDRINFOW (32-bit x86)
				mem.writeU32((structAddr + 0x00) >>> 0, 0); // ai_flags
				mem.writeU32((structAddr + 0x04) >>> 0, family); // ai_family
				mem.writeU32((structAddr + 0x08) >>> 0, socktype); // ai_socktype
				mem.writeU32((structAddr + 0x0c) >>> 0, protocol); // ai_protocol
				mem.writeU32((structAddr + 0x10) >>> 0, sockaddrLen); // ai_addrlen
				mem.writeU32((structAddr + 0x14) >>> 0, canonAddr); // ai_canonname
				mem.writeU32((structAddr + 0x18) >>> 0, sockaddrAddr); // ai_addr
				mem.writeU32((structAddr + 0x1c) >>> 0, 0); // ai_next

				this.addrInfoAllocs.set(structAddr, { structAddr, sockaddrAddr, canonAddr });
				mem.writeU32(resultPtr, structAddr);
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 4);
				return true;
			}

			case 'freeaddrinfo':
			case 'FreeAddrInfoW': {
				let cur = readArg(cpu, 0);
				while (cur !== 0) {
					const next = mem.readU32((cur + 0x1c) >>> 0);
					const alloc = this.addrInfoAllocs.get(cur);
					if (alloc) {
						this.addrInfoAllocs.delete(cur);
						mem.heapFree(alloc.canonAddr);
						mem.heapFree(alloc.sockaddrAddr);
						mem.heapFree(alloc.structAddr);
					}
					cur = next;
				}
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 1);
				return true;
			}

			case 'inet_pton':
			case 'InetPtonA':
			case 'InetPtonW': {
				const isWide = fn === 'InetPtonW';
				const family = readArg(cpu, 0) | 0;
				const srcPtr = readArg(cpu, 1);
				const dstPtr = readArg(cpu, 2);
				if (srcPtr === 0 || dstPtr === 0) {
					this.wsaLastError = WSAEFAULT;
					returnStdcall(cpu, SOCKET_ERROR, 3);
					return true;
				}
				const text = this.readString(mem, srcPtr, isWide);
				if (family === AF_INET) {
					const ip = parseIpv4ToNetOrder(text);
					if (ip === null) {
						this.wsaLastError = 0;
						returnStdcall(cpu, 0, 3);
						return true;
					}
					mem.writeU32(dstPtr, ip);
					this.wsaLastError = 0;
					returnStdcall(cpu, 1, 3);
					return true;
				}
				if (family === AF_INET6) {
					const bytes = parseIpv6ToBytes(text);
					if (bytes === null) {
						this.wsaLastError = 0;
						returnStdcall(cpu, 0, 3);
						return true;
					}
					mem.writeBytes(dstPtr, bytes);
					this.wsaLastError = 0;
					returnStdcall(cpu, 1, 3);
					return true;
				}
				this.wsaLastError = WSAEAFNOSUPPORT;
				returnStdcall(cpu, SOCKET_ERROR, 3);
				return true;
			}

			case 'inet_ntop':
			case 'InetNtopA':
			case 'InetNtopW': {
				const isWide = fn === 'InetNtopW';
				const family = readArg(cpu, 0) | 0;
				const addrPtr = readArg(cpu, 1);
				const bufPtr = readArg(cpu, 2);
				const bufSize = readArg(cpu, 3) >>> 0;
				if (addrPtr === 0 || bufPtr === 0 || bufSize === 0) {
					this.wsaLastError = WSAEINVAL;
					returnStdcall(cpu, 0, 4);
					return true;
				}
				let formatted: string;
				if (family === AF_INET) {
					formatted = formatNetOrderIpv4(mem.readU32(addrPtr));
				} else if (family === AF_INET6) {
					formatted = formatIpv6Bytes(mem.readBytes(addrPtr, 16));
				} else {
					this.wsaLastError = WSAEAFNOSUPPORT;
					returnStdcall(cpu, 0, 4);
					return true;
				}
				if (bufSize < formatted.length + 1) {
					this.wsaLastError = ERROR_INVALID_PARAMETER;
					returnStdcall(cpu, 0, 4);
					return true;
				}
				if (isWide) {
					mem.writeWString(bufPtr, formatted, bufSize);
				} else {
					mem.writeCString(bufPtr, formatted, bufSize);
				}
				this.wsaLastError = 0;
				returnStdcall(cpu, bufPtr, 4);
				return true;
			}

			case 'WSAPoll': {
				const fdArray = readArg(cpu, 0);
				const fds = readArg(cpu, 1) >>> 0;
				if (fdArray === 0 && fds > 0) {
					this.wsaLastError = WSAEFAULT;
					returnStdcall(cpu, SOCKET_ERROR, 3);
					return true;
				}
				let readyCount = 0;
				const count = Math.min(fds, 1024);
				const pollTimeout = readArg(cpu, 2) | 0;
				if (pollTimeout !== 0) {
					// wait only when every polled stream socket asks for read and none is ready yet
					const waitOn: GuestSocket[] = [];
					let anyReady = false;
					for (let i = 0; i < count; i++) {
						const entryAddr = (fdArray + i * 8) >>> 0;
						const sock = this.sockets.get(mem.readU32(entryAddr));
						const events = mem.readU16((entryAddr + 4) >>> 0);
						if (!sock || !sock.stream || (events & POLLWRNORM) !== 0) {
							anyReady = true;
							break;
						}
						this.pullStream(sock);
						if (sock.recvOffset < sock.recvBuf.byteLength || sock.shutdownRecv) {
							anyReady = true;
							break;
						}
						waitOn.push(sock);
					}
					if (!anyReady) await this.waitAnyStream(waitOn, pollTimeout);
				}
				for (let i = 0; i < count; i++) {
					const entryAddr = (fdArray + i * 8) >>> 0;
					const fd = mem.readU32(entryAddr);
					const events = mem.readU16((entryAddr + 4) >>> 0);
					let revents = 0;
					if (fd === INVALID_SOCKET || (fd | 0) < 0) {
						revents = 0;
					} else {
						const sock = this.sockets.get(fd);
						if (!sock) {
							revents = POLLNVAL;
						} else {
							this.pullStream(sock);
							const hasData = sock.recvOffset < sock.recvBuf.byteLength;
							const blockingReadable = !sock.nonBlocking && !sock.stream;
							if ((events & POLLRDNORM) !== 0 && (hasData || blockingReadable)) {
								revents |= POLLRDNORM;
							}
							if ((events & POLLWRNORM) !== 0 && !sock.shutdownSend) {
								revents |= POLLWRNORM;
							}
							if (sock.shutdownRecv && !hasData) {
								revents |= POLLHUP;
							}
						}
					}
					mem.writeU16((entryAddr + 6) >>> 0, revents & 0xffff);
					if (revents !== 0) readyCount++;
				}
				this.wsaLastError = 0;
				returnStdcall(cpu, readyCount, 3);
				return true;
			}

			case 'WSACreateEvent': {
				const handle = this.nextWsaEventHandle;
				this.nextWsaEventHandle = (this.nextWsaEventHandle + 4) >>> 0;
				this.wsaEvents.set(handle, {
					handle,
					signaled: false,
					socketHandle: 0,
					networkEvents: 0,
				});
				this.wsaLastError = 0;
				returnStdcall(cpu, handle, 0);
				return true;
			}

			case 'WSACloseEvent': {
				const hEvent = readArg(cpu, 0);
				const existed = this.wsaEvents.delete(hEvent);
				this.wsaLastError = existed ? 0 : ERROR_INVALID_HANDLE;
				returnStdcall(cpu, existed ? 1 : 0, 1);
				return true;
			}

			case 'WSASetEvent': {
				const hEvent = readArg(cpu, 0);
				const ev = this.wsaEvents.get(hEvent);
				if (!ev) {
					this.wsaLastError = ERROR_INVALID_HANDLE;
					returnStdcall(cpu, 0, 1);
					return true;
				}
				ev.signaled = true;
				this.wsaLastError = 0;
				returnStdcall(cpu, 1, 1);
				return true;
			}

			case 'WSAResetEvent': {
				const hEvent = readArg(cpu, 0);
				const ev = this.wsaEvents.get(hEvent);
				if (!ev) {
					this.wsaLastError = ERROR_INVALID_HANDLE;
					returnStdcall(cpu, 0, 1);
					return true;
				}
				ev.signaled = false;
				this.wsaLastError = 0;
				returnStdcall(cpu, 1, 1);
				return true;
			}

			case 'WSAEventSelect': {
				const s = readArg(cpu, 0);
				const hEventObject = readArg(cpu, 1);
				const lNetworkEvents = readArg(cpu, 2);
				const sock = this.sockets.get(s);
				if (!sock) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, SOCKET_ERROR, 3);
					return true;
				}
				sock.eventHandle = hEventObject;
				sock.eventMask = lNetworkEvents;
				if (hEventObject !== 0 && lNetworkEvents !== 0) {
					sock.nonBlocking = true;
					const ev = this.wsaEvents.get(hEventObject);
					if (ev) {
						ev.socketHandle = s;
						ev.networkEvents = lNetworkEvents;
						const active = this.computeSocketNetworkEvents(sock);
						if ((active & lNetworkEvents) !== 0) {
							ev.signaled = true;
						}
					}
				}
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'WSAWaitForMultipleEvents': {
				const cEvents = readArg(cpu, 0) >>> 0;
				const lphEvents = readArg(cpu, 1);
				const fWaitAll = readArg(cpu, 2) !== 0;
				if (cEvents === 0 || lphEvents === 0) {
					this.wsaLastError = WSAEINVAL;
					returnStdcall(cpu, WSA_WAIT_FAILED, 5);
					return true;
				}
				const count = Math.min(cEvents, 64);
				let firstSignaled = -1;
				let allSignaled = true;
				for (let i = 0; i < count; i++) {
					const h = mem.readU32((lphEvents + i * 4) >>> 0);
					const ev = this.wsaEvents.get(h);
					let ready = false;
					if (ev) {
						if (ev.signaled) {
							ready = true;
						} else if (ev.socketHandle !== 0) {
							const sock = this.sockets.get(ev.socketHandle);
							if (sock && (this.computeSocketNetworkEvents(sock) & ev.networkEvents) !== 0) {
								ev.signaled = true;
								ready = true;
							}
						}
					}
					if (ready && firstSignaled < 0) firstSignaled = i;
					if (!ready) allSignaled = false;
				}
				this.wsaLastError = 0;
				if (fWaitAll) {
					returnStdcall(cpu, allSignaled ? WSA_WAIT_EVENT_0 : WSA_WAIT_TIMEOUT, 5);
				} else {
					returnStdcall(cpu, firstSignaled >= 0 ? (WSA_WAIT_EVENT_0 + firstSignaled) >>> 0 : WSA_WAIT_TIMEOUT, 5);
				}
				return true;
			}

			case 'WSAEnumNetworkEvents': {
				const s = readArg(cpu, 0);
				const hEventObject = readArg(cpu, 1);
				const lpNetworkEvents = readArg(cpu, 2);
				const sock = this.sockets.get(s);
				if (!sock) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, SOCKET_ERROR, 3);
					return true;
				}
				const active = this.computeSocketNetworkEvents(sock) & (sock.eventMask || 0xffff);
				sock.connectEventPending = false;
				if (hEventObject !== 0) {
					const ev = this.wsaEvents.get(hEventObject);
					if (ev) ev.signaled = false;
				}
				if (lpNetworkEvents !== 0) {
					mem.zero(lpNetworkEvents, 44);
					mem.writeU32(lpNetworkEvents, active >>> 0);
				}
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'WSAIoctl': {
				// (s, dwIoControlCode, lpvInBuffer, cbInBuffer, lpvOutBuffer, cbOutBuffer, lpcbBytesReturned, lpOverlapped, lpCompletionRoutine)
				const s = readArg(cpu, 0);
				const cmd = readArg(cpu, 1) >>> 0;
				const inBuf = readArg(cpu, 2);
				const inLen = readArg(cpu, 3) >>> 0;
				const outBuf = readArg(cpu, 4);
				const outLen = readArg(cpu, 5) >>> 0;
				const bytesRetPtr = readArg(cpu, 6);
				const sock = this.sockets.get(s);
				if (!sock) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, SOCKET_ERROR, 9);
					return true;
				}
				if (cmd === FIONBIO && inBuf !== 0 && inLen >= 4) {
					sock.nonBlocking = mem.readU32(inBuf) !== 0;
					if (bytesRetPtr !== 0) mem.writeU32(bytesRetPtr, 0);
					this.wsaLastError = 0;
					returnStdcall(cpu, 0, 9);
					return true;
				}
				if (cmd === FIONREAD && outBuf !== 0 && outLen >= 4) {
					const avail = Math.max(0, sock.recvBuf.byteLength - sock.recvOffset);
					mem.writeU32(outBuf, avail);
					if (bytesRetPtr !== 0) mem.writeU32(bytesRetPtr, 4);
					this.wsaLastError = 0;
					returnStdcall(cpu, 0, 9);
					return true;
				}
				if (cmd === SIO_GET_EXTENSION_FUNCTION_POINTER) {
					this.wsaLastError = WSAEOPNOTSUPP;
					returnStdcall(cpu, SOCKET_ERROR, 9);
					return true;
				}
				if (
					cmd === SIO_KEEPALIVE_VALS ||
					cmd === SIO_UDP_CONNRESET ||
					cmd === SIO_LOOPBACK_FAST_PATH
				) {
					if (bytesRetPtr !== 0) mem.writeU32(bytesRetPtr, 0);
					this.wsaLastError = 0;
					returnStdcall(cpu, 0, 9);
					return true;
				}
				if (bytesRetPtr !== 0) mem.writeU32(bytesRetPtr, 0);
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 9);
				return true;
			}

			case 'shutdown': {
				const s = readArg(cpu, 0);
				const how = readArg(cpu, 1) | 0;
				const sock = this.sockets.get(s);
				if (!sock) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, SOCKET_ERROR, 2);
					return true;
				}
				if (how === 0 || how === 2) sock.shutdownRecv = true;
				if (how === 1 || how === 2) sock.shutdownSend = true;
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 2);
				return true;
			}

			case 'getpeername': {
				const s = readArg(cpu, 0);
				const namePtr = readArg(cpu, 1);
				const namelenPtr = readArg(cpu, 2);
				const sock = this.sockets.get(s);
				if (!sock) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, SOCKET_ERROR, 3);
					return true;
				}
				if (!sock.connected) {
					this.wsaLastError = WSAENOTCONN;
					returnStdcall(cpu, SOCKET_ERROR, 3);
					return true;
				}
				if (namePtr === 0 || namelenPtr === 0 || mem.readU32(namelenPtr) < 16) {
					this.wsaLastError = WSAEFAULT;
					returnStdcall(cpu, SOCKET_ERROR, 3);
					return true;
				}
				mem.zero(namePtr, 16);
				mem.writeU16(namePtr, AF_INET);
				mem.writeU16((namePtr + 2) >>> 0, swap16(sock.remotePort));
				mem.writeU32((namePtr + 4) >>> 0, sock.remoteIp);
				mem.writeU32(namelenPtr, 16);
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'getsockname': {
				const s = readArg(cpu, 0);
				const namePtr = readArg(cpu, 1);
				const namelenPtr = readArg(cpu, 2);
				const sock = this.sockets.get(s);
				if (!sock) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, SOCKET_ERROR, 3);
					return true;
				}
				if (namePtr === 0 || namelenPtr === 0 || mem.readU32(namelenPtr) < 16) {
					this.wsaLastError = WSAEFAULT;
					returnStdcall(cpu, SOCKET_ERROR, 3);
					return true;
				}
				mem.zero(namePtr, 16);
				mem.writeU16(namePtr, AF_INET);
				mem.writeU16((namePtr + 2) >>> 0, swap16(sock.localPort));
				mem.writeU32((namePtr + 4) >>> 0, sock.localIp);
				mem.writeU32(namelenPtr, 16);
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'WSAStringToAddressA':
			case 'WSAStringToAddressW': {
				const isWide = fn.endsWith('W');
				const strPtr = readArg(cpu, 0);
				const family = readArg(cpu, 1) | 0;
				const addrPtr = readArg(cpu, 3);
				const addrLenPtr = readArg(cpu, 4);
				if (strPtr === 0 || addrPtr === 0 || addrLenPtr === 0) {
					this.wsaLastError = WSAEFAULT;
					returnStdcall(cpu, SOCKET_ERROR, 5);
					return true;
				}
				const raw = this.readString(mem, strPtr, isWide).trim();
				const availLen = mem.readU32(addrLenPtr);

				if (family === AF_INET || (family === 0 && !raw.includes(':'))) {
					let host = raw;
					let port = 0;
					const colon = raw.lastIndexOf(':');
					if (colon > 0) {
						host = raw.slice(0, colon);
						port = Number.parseInt(raw.slice(colon + 1), 10) || 0;
					}
					const ip = parseIpv4ToNetOrder(host);
					if (ip === null) {
						this.wsaLastError = WSAEINVAL;
						returnStdcall(cpu, SOCKET_ERROR, 5);
						return true;
					}
					if (availLen < 16) {
						mem.writeU32(addrLenPtr, 16);
						this.wsaLastError = WSAEFAULT;
						returnStdcall(cpu, SOCKET_ERROR, 5);
						return true;
					}
					mem.zero(addrPtr, 16);
					mem.writeU16(addrPtr, AF_INET);
					mem.writeU16((addrPtr + 2) >>> 0, swap16(port));
					mem.writeU32((addrPtr + 4) >>> 0, ip);
					mem.writeU32(addrLenPtr, 16);
					this.wsaLastError = 0;
					returnStdcall(cpu, 0, 5);
					return true;
				}

				if (family === AF_INET6 || family === 0) {
					let host = raw;
					let port = 0;
					if (raw.startsWith('[')) {
						const close = raw.indexOf(']');
						if (close > 0) {
							host = raw.slice(1, close);
							if (raw[close + 1] === ':') {
								port = Number.parseInt(raw.slice(close + 2), 10) || 0;
							}
						}
					}
					const bytes = parseIpv6ToBytes(host);
					if (bytes === null) {
						this.wsaLastError = WSAEINVAL;
						returnStdcall(cpu, SOCKET_ERROR, 5);
						return true;
					}
					if (availLen < 28) {
						mem.writeU32(addrLenPtr, 28);
						this.wsaLastError = WSAEFAULT;
						returnStdcall(cpu, SOCKET_ERROR, 5);
						return true;
					}
					mem.zero(addrPtr, 28);
					mem.writeU16(addrPtr, AF_INET6);
					mem.writeU16((addrPtr + 2) >>> 0, swap16(port));
					mem.writeBytes((addrPtr + 8) >>> 0, bytes);
					mem.writeU32(addrLenPtr, 28);
					this.wsaLastError = 0;
					returnStdcall(cpu, 0, 5);
					return true;
				}

				this.wsaLastError = WSAEAFNOSUPPORT;
				returnStdcall(cpu, SOCKET_ERROR, 5);
				return true;
			}

			case 'WSAAddressToStringA':
			case 'WSAAddressToStringW': {
				const isWide = fn.endsWith('W');
				const addrPtr = readArg(cpu, 0);
				const addrLen = readArg(cpu, 1) >>> 0;
				const strPtr = readArg(cpu, 3);
				const strLenPtr = readArg(cpu, 4);
				if (addrPtr === 0 || strLenPtr === 0 || addrLen < 8) {
					this.wsaLastError = WSAEFAULT;
					returnStdcall(cpu, SOCKET_ERROR, 5);
					return true;
				}
				const family = mem.readU16(addrPtr);
				let formatted = '';
				if (family === AF_INET && addrLen >= 16) {
					const port = swap16(mem.readU16((addrPtr + 2) >>> 0));
					const ipStr = formatNetOrderIpv4(mem.readU32((addrPtr + 4) >>> 0));
					formatted = port !== 0 ? `${ipStr}:${port}` : ipStr;
				} else if (family === AF_INET6 && addrLen >= 28) {
					const port = swap16(mem.readU16((addrPtr + 2) >>> 0));
					const ipStr = formatIpv6Bytes(mem.readBytes((addrPtr + 8) >>> 0, 16));
					formatted = port !== 0 ? `[${ipStr}]:${port}` : ipStr;
				} else {
					this.wsaLastError = WSAEINVAL;
					returnStdcall(cpu, SOCKET_ERROR, 5);
					return true;
				}
				const needed = formatted.length + 1;
				const avail = mem.readU32(strLenPtr);
				if (strPtr === 0 || avail < needed) {
					mem.writeU32(strLenPtr, needed);
					this.wsaLastError = WSAEFAULT;
					returnStdcall(cpu, SOCKET_ERROR, 5);
					return true;
				}
				if (isWide) {
					mem.writeWString(strPtr, formatted, avail);
				} else {
					mem.writeCString(strPtr, formatted, avail);
				}
				mem.writeU32(strLenPtr, needed);
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 5);
				return true;
			}

			case 'WSAGetOverlappedResult': {
				const s = readArg(cpu, 0);
				const overlappedPtr = readArg(cpu, 1);
				const transferPtr = readArg(cpu, 2);
				const flagsPtr = readArg(cpu, 4);
				if (!this.sockets.has(s)) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, 0, 5);
					return true;
				}
				const transferred = overlappedPtr !== 0 ? mem.readU32((overlappedPtr + 4) >>> 0) : 0;
				if (transferPtr !== 0) mem.writeU32(transferPtr, transferred);
				if (flagsPtr !== 0) mem.writeU32(flagsPtr, 0);
				this.wsaLastError = 0;
				returnStdcall(cpu, 1, 5);
				return true;
			}

			default:
				return false;
		}
	}

	private computeSocketNetworkEvents(sock: GuestSocket): number {
		let events = 0;
		this.pullStream(sock);
		const hasData = sock.recvOffset < sock.recvBuf.byteLength;
		if (hasData) events |= FD_READ;
		if (sock.connected && !sock.shutdownSend) events |= FD_WRITE;
		if (sock.connectEventPending) events |= FD_CONNECT;
		if (sock.shutdownRecv && !hasData) events |= FD_CLOSE;
		return events;
	}

	private async dispatchDnsApi(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): Promise<boolean> {
		switch (fn) {
			case 'DnsIsZtEnabled': {
				returnStdcall(cpu, 0, 0);
				return true;
			}
			case 'DnsQuery_A':
			case 'DnsQuery_W':
			case 'DnsQuery_UTF8': {
				const isWide = fn === 'DnsQuery_W';
				const namePtr = readArg(cpu, 0);
				const wType = readArg(cpu, 1) & 0xffff;
				const ppResults = readArg(cpu, 4);
				if (namePtr === 0 || ppResults === 0) {
					returnStdcall(cpu, ERROR_INVALID_PARAMETER, 6);
					return true;
				}
				const host = this.readString(mem, namePtr, isWide).trim();
				if (host.length === 0) {
					mem.writeU32(ppResults, 0);
					returnStdcall(cpu, ERROR_INVALID_NAME, 6);
					return true;
				}

				const queryType = wType === DNS_TYPE_ANY ? DNS_TYPE_A : wType;
				if (queryType !== DNS_TYPE_A && queryType !== DNS_TYPE_AAAA) {
					mem.writeU32(ppResults, 0);
					returnStdcall(cpu, DNS_INFO_NO_RECORDS, 6);
					return true;
				}

				const recordAddr = mem.heapAlloc(40, true);
				const nameAddr = isWide
					? mem.heapAlloc((host.length + 1) * 2, true)
					: mem.heapAlloc(host.length + 1, true);
				if (isWide) {
					mem.writeWString(nameAddr, host);
				} else {
					mem.writeCString(nameAddr, host);
				}

				const charSetBits = isWide ? 1 : fn === 'DnsQuery_UTF8' ? 2 : 3;
				const flagsDw = 1 | (charSetBits << 3); // Section=Answer(1) | CharSet

				mem.writeU32((recordAddr + 0x00) >>> 0, 0); // pNext
				mem.writeU32((recordAddr + 0x04) >>> 0, nameAddr); // pName
				mem.writeU16((recordAddr + 0x08) >>> 0, queryType); // wType
				mem.writeU16((recordAddr + 0x0a) >>> 0, queryType === DNS_TYPE_AAAA ? 16 : 4); // wDataLength
				mem.writeU32((recordAddr + 0x0c) >>> 0, flagsDw); // Flags.DW
				mem.writeU32((recordAddr + 0x10) >>> 0, 300); // dwTtl
				mem.writeU32((recordAddr + 0x14) >>> 0, 0); // dwReserved

				if (queryType === DNS_TYPE_A) {
					const ip = this.resolveHostToNetIp(host);
					mem.writeU32((recordAddr + 0x18) >>> 0, ip);
				} else {
					const v6 = parseIpv6ToBytes(host);
					if (v6) {
						mem.writeBytes((recordAddr + 0x18) >>> 0, v6);
					} else {
						const ip = this.resolveHostToNetIp(host);
						if (ip === parseIpv4ToNetOrder('127.0.0.1')) {
							mem.writeU8((recordAddr + 0x18 + 15) >>> 0, 1);
						} else {
							mem.writeU8((recordAddr + 0x18 + 10) >>> 0, 0xff);
							mem.writeU8((recordAddr + 0x18 + 11) >>> 0, 0xff);
							mem.writeU32((recordAddr + 0x18 + 12) >>> 0, ip);
						}
					}
				}

				this.dnsRecordAllocs.set(recordAddr, { recordAddr, nameAddr });
				mem.writeU32(ppResults, recordAddr);
				returnStdcall(cpu, ERROR_SUCCESS, 6);
				return true;
			}

			case 'DnsRecordListFree':
			case 'DnsFree': {
				let cur = readArg(cpu, 0);
				let guard = 0;
				while (cur !== 0 && guard++ < 256) {
					const next = mem.readU32(cur);
					const alloc = this.dnsRecordAllocs.get(cur);
					if (alloc) {
						this.dnsRecordAllocs.delete(cur);
						mem.heapFree(alloc.nameAddr);
						mem.heapFree(alloc.recordAddr);
						cur = next;
					} else {
						break;
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}

			case 'DnsValidateName_W': {
				const namePtr = readArg(cpu, 0);
				if (namePtr === 0) {
					returnStdcall(cpu, ERROR_INVALID_NAME, 2);
					return true;
				}
				const name = mem.readWString(namePtr).trim();
				if (name.length === 0 || name.length > 255) {
					returnStdcall(cpu, ERROR_INVALID_NAME, 2);
					return true;
				}
				const labels = name.replace(/\.$/, '').split('.');
				const valid = labels.every(
					(lbl) => lbl.length >= 1 && lbl.length <= 63 && /^[A-Za-z0-9_-]+$/.test(lbl),
				);
				returnStdcall(cpu, valid ? ERROR_SUCCESS : ERROR_INVALID_NAME, 2);
				return true;
			}

			default:
				return false;
		}
	}

	private writeDefaultForwardRow(mem: GuestMemory, rowAddr: number): void {
		mem.zero(rowAddr, 56);
		mem.writeU32((rowAddr + 0x00) >>> 0, 0); // dwForwardDest (0.0.0.0)
		mem.writeU32((rowAddr + 0x04) >>> 0, 0); // dwForwardMask (0.0.0.0)
		mem.writeU32((rowAddr + 0x08) >>> 0, 0); // dwForwardPolicy
		mem.writeU32((rowAddr + 0x0c) >>> 0, parseIpv4ToNetOrder(VIBE_ADAPTER_GW)!); // dwForwardNextHop
		mem.writeU32((rowAddr + 0x10) >>> 0, VIBE_ADAPTER_IF_INDEX); // dwForwardIfIndex
		mem.writeU32((rowAddr + 0x14) >>> 0, 4); // MIB_IPROUTE_TYPE_INDIRECT
		mem.writeU32((rowAddr + 0x18) >>> 0, 3); // MIB_IPPROTO_NETMGMT
		mem.writeU32((rowAddr + 0x1c) >>> 0, 0); // dwForwardAge
		mem.writeU32((rowAddr + 0x20) >>> 0, 0); // dwForwardNextHopAS
		mem.writeU32((rowAddr + 0x24) >>> 0, 10); // dwForwardMetric1
	}

	private async dispatchIpHlpApi(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): Promise<boolean> {
		switch (fn) {
			case 'GetAdaptersAddresses': {
				// (Family, Flags, Reserved, AdapterAddresses, SizePointer)
				const bufPtr = readArg(cpu, 3);
				const sizePtr = readArg(cpu, 4);
				if (sizePtr === 0) {
					returnStdcall(cpu, ERROR_INVALID_PARAMETER, 5);
					return true;
				}
				const requiredSize = 768;
				const avail = mem.readU32(sizePtr);
				if (bufPtr === 0 || avail < requiredSize) {
					mem.writeU32(sizePtr, requiredSize);
					returnStdcall(cpu, ERROR_BUFFER_OVERFLOW, 5);
					return true;
				}
				mem.zero(bufPtr, requiredSize);

				// Layout inside caller buffer:
				// +0x000: IP_ADAPTER_ADDRESSES (376 bytes)
				// +0x180: IP_ADAPTER_UNICAST_ADDRESS (48 bytes)
				// +0x1b0: sockaddr_in for unicast (16 bytes)
				// +0x1c0: IP_ADAPTER_DNS_SERVER_ADDRESS (24 bytes)
				// +0x1d8: sockaddr_in for DNS (16 bytes)
				// +0x1f0: AdapterName ANSI (64 bytes)
				// +0x230: DnsSuffix UTF-16 (8 bytes)
				// +0x238: FriendlyName UTF-16 (64 bytes)
				// +0x278: Description UTF-16 (128 bytes)
				const unicastAddr = (bufPtr + 0x180) >>> 0;
				const unicastSockAddr = (bufPtr + 0x1b0) >>> 0;
				const dnsAddr = (bufPtr + 0x1c0) >>> 0;
				const dnsSockAddr = (bufPtr + 0x1d8) >>> 0;
				const adapterNamePtr = (bufPtr + 0x1f0) >>> 0;
				const dnsSuffixPtr = (bufPtr + 0x230) >>> 0;
				const friendlyPtr = (bufPtr + 0x238) >>> 0;
				const descPtr = (bufPtr + 0x278) >>> 0;

				mem.writeCString(adapterNamePtr, VIBE_ADAPTER_NAME, 64);
				mem.writeWString(dnsSuffixPtr, '', 4);
				mem.writeWString(friendlyPtr, VIBE_ADAPTER_FRIENDLY, 32);
				mem.writeWString(descPtr, VIBE_ADAPTER_DESC, 64);

				// Unicast sockaddr_in (10.0.2.15)
				mem.writeU16(unicastSockAddr, AF_INET);
				mem.writeU32((unicastSockAddr + 4) >>> 0, parseIpv4ToNetOrder(VIBE_ADAPTER_IPV4)!);

				// IP_ADAPTER_UNICAST_ADDRESS
				mem.writeU32((unicastAddr + 0x00) >>> 0, 48); // Length
				mem.writeU32((unicastAddr + 0x0c) >>> 0, unicastSockAddr); // Address.lpSockaddr
				mem.writeU32((unicastAddr + 0x10) >>> 0, 16); // Address.iSockaddrLength
				mem.writeU32((unicastAddr + 0x14) >>> 0, 3); // IpPrefixOriginDhcp
				mem.writeU32((unicastAddr + 0x18) >>> 0, 2); // IpSuffixOriginDhcp
				mem.writeU32((unicastAddr + 0x1c) >>> 0, 4); // IpDadStatePreferred
				mem.writeU8((unicastAddr + 0x2c) >>> 0, 24); // OnLinkPrefixLength

				// DNS sockaddr_in (1.1.1.1)
				mem.writeU16(dnsSockAddr, AF_INET);
				mem.writeU32((dnsSockAddr + 4) >>> 0, parseIpv4ToNetOrder(VIBE_ADAPTER_DNS)!);

				// IP_ADAPTER_DNS_SERVER_ADDRESS
				mem.writeU32((dnsAddr + 0x00) >>> 0, 24); // Length
				mem.writeU32((dnsAddr + 0x0c) >>> 0, dnsSockAddr); // Address.lpSockaddr
				mem.writeU32((dnsAddr + 0x10) >>> 0, 16); // Address.iSockaddrLength

				// IP_ADAPTER_ADDRESSES (x86-32)
				mem.writeU32((bufPtr + 0x00) >>> 0, 376); // Length
				mem.writeU32((bufPtr + 0x04) >>> 0, VIBE_ADAPTER_IF_INDEX); // IfIndex
				mem.writeU32((bufPtr + 0x08) >>> 0, 0); // Next
				mem.writeU32((bufPtr + 0x0c) >>> 0, adapterNamePtr); // AdapterName
				mem.writeU32((bufPtr + 0x10) >>> 0, unicastAddr); // FirstUnicastAddress
				mem.writeU32((bufPtr + 0x1c) >>> 0, dnsAddr); // FirstDnsServerAddress
				mem.writeU32((bufPtr + 0x20) >>> 0, dnsSuffixPtr); // DnsSuffix
				mem.writeU32((bufPtr + 0x24) >>> 0, descPtr); // Description
				mem.writeU32((bufPtr + 0x28) >>> 0, friendlyPtr); // FriendlyName
				mem.writeBytes((bufPtr + 0x2c) >>> 0, VIBE_ADAPTER_MAC); // PhysicalAddress
				mem.writeU32((bufPtr + 0x34) >>> 0, VIBE_ADAPTER_MAC.byteLength); // PhysicalAddressLength
				mem.writeU32((bufPtr + 0x38) >>> 0, 0x0081); // Flags (DDNS | IPv4 enabled)
				mem.writeU32((bufPtr + 0x3c) >>> 0, 1500); // Mtu
				mem.writeU32((bufPtr + 0x40) >>> 0, VIBE_ADAPTER_IF_TYPE_ETHERNET); // IfType
				mem.writeU32((bufPtr + 0x44) >>> 0, 1); // OperStatus = IfOperStatusUp
				mem.writeU32((bufPtr + 0x48) >>> 0, VIBE_ADAPTER_IF_INDEX); // Ipv6IfIndex
				mem.writeU64((bufPtr + 0x8c) >>> 0, 1_000_000_000n); // TransmitLinkSpeed
				mem.writeU64((bufPtr + 0x94) >>> 0, 1_000_000_000n); // ReceiveLinkSpeed
				mem.writeU64((bufPtr + 0xb0) >>> 0, VIBE_ADAPTER_LUID); // Luid

				mem.writeU32(sizePtr, requiredSize);
				returnStdcall(cpu, ERROR_SUCCESS, 5);
				return true;
			}

			case 'GetAdaptersInfo': {
				const bufPtr = readArg(cpu, 0);
				const sizePtr = readArg(cpu, 1);
				if (sizePtr === 0) {
					returnStdcall(cpu, ERROR_INVALID_PARAMETER, 2);
					return true;
				}
				const requiredSize = 640;
				const avail = mem.readU32(sizePtr);
				if (bufPtr === 0 || avail < requiredSize) {
					mem.writeU32(sizePtr, requiredSize);
					returnStdcall(cpu, ERROR_BUFFER_OVERFLOW, 2);
					return true;
				}
				mem.zero(bufPtr, requiredSize);
				mem.writeU32((bufPtr + 0x000) >>> 0, 0); // Next
				mem.writeU32((bufPtr + 0x004) >>> 0, VIBE_ADAPTER_IF_INDEX); // ComboIndex
				mem.writeCString((bufPtr + 0x008) >>> 0, VIBE_ADAPTER_NAME, 260);
				mem.writeCString((bufPtr + 0x10c) >>> 0, VIBE_ADAPTER_DESC, 132);
				mem.writeU32((bufPtr + 0x190) >>> 0, VIBE_ADAPTER_MAC.byteLength);
				mem.writeBytes((bufPtr + 0x194) >>> 0, VIBE_ADAPTER_MAC);
				mem.writeU32((bufPtr + 0x19c) >>> 0, VIBE_ADAPTER_IF_INDEX); // Index
				mem.writeU32((bufPtr + 0x1a0) >>> 0, VIBE_ADAPTER_IF_TYPE_ETHERNET); // Type
				mem.writeU32((bufPtr + 0x1a4) >>> 0, 1); // DhcpEnabled
				// IpAddressList (offset 0x1ac, 40 bytes)
				mem.writeCString((bufPtr + 0x1b0) >>> 0, VIBE_ADAPTER_IPV4, 16);
				mem.writeCString((bufPtr + 0x1c0) >>> 0, VIBE_ADAPTER_MASK, 16);
				mem.writeU32((bufPtr + 0x1d0) >>> 0, 1);
				// GatewayList (offset 0x1d4, 40 bytes)
				mem.writeCString((bufPtr + 0x1d8) >>> 0, VIBE_ADAPTER_GW, 16);
				mem.writeCString((bufPtr + 0x1e8) >>> 0, '255.255.255.255', 16);

				mem.writeU32(sizePtr, requiredSize);
				returnStdcall(cpu, ERROR_SUCCESS, 2);
				return true;
			}

			case 'GetBestRoute': {
				const rowPtr = readArg(cpu, 2);
				if (rowPtr === 0) {
					returnStdcall(cpu, ERROR_INVALID_PARAMETER, 3);
					return true;
				}
				this.writeDefaultForwardRow(mem, rowPtr);
				returnStdcall(cpu, ERROR_SUCCESS, 3);
				return true;
			}

			case 'GetBestInterface':
			case 'GetBestInterfaceEx': {
				const ifIdxPtr = readArg(cpu, 1);
				if (ifIdxPtr === 0) {
					returnStdcall(cpu, ERROR_INVALID_PARAMETER, 2);
					return true;
				}
				mem.writeU32(ifIdxPtr, VIBE_ADAPTER_IF_INDEX);
				returnStdcall(cpu, ERROR_SUCCESS, 2);
				return true;
			}

			case 'GetIpForwardTable': {
				const tablePtr = readArg(cpu, 0);
				const sizePtr = readArg(cpu, 1);
				if (sizePtr === 0) {
					returnStdcall(cpu, ERROR_INVALID_PARAMETER, 3);
					return true;
				}
				const requiredSize = 4 + 56;
				const avail = mem.readU32(sizePtr);
				if (tablePtr === 0 || avail < requiredSize) {
					mem.writeU32(sizePtr, requiredSize);
					returnStdcall(cpu, ERROR_INSUFFICIENT_BUFFER, 3);
					return true;
				}
				mem.writeU32(tablePtr, 1); // dwNumEntries
				this.writeDefaultForwardRow(mem, (tablePtr + 4) >>> 0);
				mem.writeU32(sizePtr, requiredSize);
				returnStdcall(cpu, ERROR_SUCCESS, 3);
				return true;
			}

			case 'GetTcpTable': {
				const tablePtr = readArg(cpu, 0);
				const sizePtr = readArg(cpu, 1);
				if (sizePtr === 0) {
					returnStdcall(cpu, ERROR_INVALID_PARAMETER, 3);
					return true;
				}
				const tcpSockets = [...this.sockets.values()].filter(
					(s) => s.type === SOCK_STREAM || s.protocol === IPPROTO_TCP,
				);
				const requiredSize = 4 + tcpSockets.length * 20;
				const avail = mem.readU32(sizePtr);
				if (tablePtr === 0 || avail < requiredSize) {
					mem.writeU32(sizePtr, requiredSize);
					returnStdcall(cpu, ERROR_INSUFFICIENT_BUFFER, 3);
					return true;
				}
				mem.writeU32(tablePtr, tcpSockets.length);
				for (let i = 0; i < tcpSockets.length; i++) {
					const s = tcpSockets[i];
					const row = (tablePtr + 4 + i * 20) >>> 0;
					mem.writeU32((row + 0) >>> 0, s.connected ? 5 : 2); // ESTAB or LISTEN
					mem.writeU32((row + 4) >>> 0, s.localIp);
					mem.writeU32((row + 8) >>> 0, swap16(s.localPort));
					mem.writeU32((row + 12) >>> 0, s.remoteIp);
					mem.writeU32((row + 16) >>> 0, swap16(s.remotePort));
				}
				mem.writeU32(sizePtr, requiredSize);
				returnStdcall(cpu, ERROR_SUCCESS, 3);
				return true;
			}

			case 'GetUdpTable': {
				const tablePtr = readArg(cpu, 0);
				const sizePtr = readArg(cpu, 1);
				if (sizePtr === 0) {
					returnStdcall(cpu, ERROR_INVALID_PARAMETER, 3);
					return true;
				}
				const udpSockets = [...this.sockets.values()].filter(
					(s) => s.type === SOCK_DGRAM || s.protocol === IPPROTO_UDP,
				);
				const requiredSize = 4 + udpSockets.length * 8;
				const avail = mem.readU32(sizePtr);
				if (tablePtr === 0 || avail < requiredSize) {
					mem.writeU32(sizePtr, requiredSize);
					returnStdcall(cpu, ERROR_INSUFFICIENT_BUFFER, 3);
					return true;
				}
				mem.writeU32(tablePtr, udpSockets.length);
				for (let i = 0; i < udpSockets.length; i++) {
					const s = udpSockets[i];
					const row = (tablePtr + 4 + i * 8) >>> 0;
					mem.writeU32((row + 0) >>> 0, s.localIp);
					mem.writeU32((row + 4) >>> 0, swap16(s.localPort));
				}
				mem.writeU32(sizePtr, requiredSize);
				returnStdcall(cpu, ERROR_SUCCESS, 3);
				return true;
			}

			case 'NotifyAddrChange': {
				const handlePtr = readArg(cpu, 0);
				const overlappedPtr = readArg(cpu, 1);
				if (overlappedPtr !== 0) {
					if (handlePtr !== 0) {
						const h = this.nextNotifyHandle;
						this.nextNotifyHandle = (this.nextNotifyHandle + 4) >>> 0;
						mem.writeU32(handlePtr, h);
					}
					returnStdcall(cpu, ERROR_IO_PENDING, 2);
					return true;
				}
				returnStdcall(cpu, ERROR_SUCCESS, 2);
				return true;
			}

			case 'CancelIPChangeNotify': {
				returnStdcall(cpu, 1, 1);
				return true;
			}

			case 'ConvertInterfaceLuidToNameW': {
				const luidPtr = readArg(cpu, 0);
				const namePtr = readArg(cpu, 1);
				const nameLen = readArg(cpu, 2) >>> 0;
				if (luidPtr === 0 || namePtr === 0) {
					returnStdcall(cpu, ERROR_INVALID_PARAMETER, 3);
					return true;
				}
				const luid = mem.readU64(luidPtr);
				const netLuidIndex = Number((luid >> 24n) & 0xff_ffffn) || VIBE_ADAPTER_IF_INDEX;
				const ifName = `ethernet_${netLuidIndex}`;
				if (nameLen < ifName.length + 1) {
					returnStdcall(cpu, ERROR_NOT_ENOUGH_MEMORY, 3);
					return true;
				}
				mem.writeWString(namePtr, ifName, nameLen);
				returnStdcall(cpu, ERROR_SUCCESS, 3);
				return true;
			}

			case 'ConvertInterfaceNameToLuidW': {
				const namePtr = readArg(cpu, 0);
				const luidPtr = readArg(cpu, 1);
				if (namePtr === 0 || luidPtr === 0) {
					returnStdcall(cpu, ERROR_INVALID_PARAMETER, 2);
					return true;
				}
				const ifName = mem.readWString(namePtr).trim();
				if (ifName.length === 0) {
					returnStdcall(cpu, ERROR_INVALID_NAME, 2);
					return true;
				}
				const match = /(\d+)$/.exec(ifName);
				const idx = match ? Number.parseInt(match[1], 10) : VIBE_ADAPTER_IF_INDEX;
				const luid = (BigInt(VIBE_ADAPTER_IF_TYPE_ETHERNET) << 48n) | (BigInt(idx & 0xff_ffff) << 24n);
				mem.writeU64(luidPtr, luid);
				returnStdcall(cpu, ERROR_SUCCESS, 2);
				return true;
			}

			default:
				return false;
		}
	}

	private async dispatchLibcurl(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
		onHleThunk?: (thunkAddr: number) => void,
	): Promise<boolean> {
		// All libcurl exports use cdecl on x86-32 (argCount = 0 pops only the return address).
		switch (fn) {
			case 'curl_global_init': {
				returnStdcall(cpu, CURLE_OK, 0);
				return true;
			}

			case 'curl_global_cleanup': {
				returnStdcall(cpu, 0, 0);
				return true;
			}

			case 'curl_version': {
				if (this.curlVersionStrAddr === 0) {
					this.curlVersionStrAddr = mem.allocStaticStringA('libcurl/8.7.1 vibeOS-Wisp');
				}
				returnStdcall(cpu, this.curlVersionStrAddr, 0);
				return true;
			}

			case 'curl_easy_init': {
				const handle = this.nextCurlHandle;
				this.nextCurlHandle = (this.nextCurlHandle + 4) >>> 0;
				this.curlHandles.set(handle, {
					handle,
					url: '',
					customRequest: null,
					userAgent: '',
					isPost: false,
					followLocation: false,
					postFieldsPtr: 0,
					postFieldSize: -1,
					httpHeaderSlist: 0,
					writeFunction: 0,
					writeData: 0,
					responseCode: 0,
					responseContentType: '',
					responseBody: new Uint8Array(0),
				});
				returnStdcall(cpu, handle, 0);
				return true;
			}

			case 'curl_easy_setopt': {
				const handleId = readArg(cpu, 0);
				const option = readArg(cpu, 1) >>> 0;
				const param = readArg(cpu, 2);
				const easy = this.curlHandles.get(handleId);
				if (!easy) {
					returnStdcall(cpu, CURLE_BAD_FUNCTION_ARGUMENT, 0);
					return true;
				}
				switch (option) {
					case CURLOPT_URL:
						easy.url = param !== 0 ? mem.readCString(param) : '';
						break;
					case CURLOPT_WRITEDATA:
						easy.writeData = param >>> 0;
						break;
					case CURLOPT_WRITEFUNCTION:
						easy.writeFunction = param >>> 0;
						break;
					case CURLOPT_HTTPHEADER:
						easy.httpHeaderSlist = param >>> 0;
						break;
					case CURLOPT_POSTFIELDS:
						easy.postFieldsPtr = param >>> 0;
						if (param !== 0) easy.isPost = true;
						break;
					case CURLOPT_POSTFIELDSIZE:
						easy.postFieldSize = param | 0;
						break;
					case CURLOPT_CUSTOMREQUEST:
						easy.customRequest = param !== 0 ? mem.readCString(param) : null;
						break;
					case CURLOPT_USERAGENT:
						easy.userAgent = param !== 0 ? mem.readCString(param) : '';
						break;
					case CURLOPT_FOLLOWLOCATION:
						easy.followLocation = param !== 0;
						break;
					case CURLOPT_POST:
						easy.isPost = param !== 0;
						break;
					default:
						break;
				}
				returnStdcall(cpu, CURLE_OK, 0);
				return true;
			}

			case 'curl_easy_perform': {
				const handleId = readArg(cpu, 0);
				const easy = this.curlHandles.get(handleId);
				if (!easy) {
					returnStdcall(cpu, CURLE_BAD_FUNCTION_ARGUMENT, 0);
					return true;
				}
				if (easy.url.length === 0) {
					returnStdcall(cpu, CURLE_URL_MALFORMAT, 0);
					return true;
				}

				const method = easy.customRequest ?? (easy.isPost || easy.postFieldsPtr !== 0 ? 'POST' : 'GET');
				const headers: Record<string, string> = {};
				if (easy.userAgent.length > 0) {
					headers['User-Agent'] = easy.userAgent;
				}

				// Walk curl_slist chain (struct curl_slist { char *data; struct curl_slist *next; })
				let node = easy.httpHeaderSlist;
				let guard = 0;
				while (node !== 0 && guard++ < 256) {
					const dataPtr = mem.readU32(node);
					if (dataPtr !== 0) {
						const line = mem.readCString(dataPtr);
						const colon = line.indexOf(':');
						if (colon > 0) {
							const name = line.slice(0, colon).trim();
							const value = line.slice(colon + 1).trim();
							if (name.length > 0) {
								if (value.length === 0) {
									delete headers[name];
								} else {
									headers[name] = value;
								}
							}
						}
					}
					node = mem.readU32((node + 4) >>> 0);
				}

				let body: Uint8Array | undefined;
				if (easy.postFieldsPtr !== 0) {
					if (easy.postFieldSize >= 0) {
						body = mem.readBytes(easy.postFieldsPtr, easy.postFieldSize);
					} else {
						body = new TextEncoder().encode(mem.readCString(easy.postFieldsPtr));
					}
				}

				let res: WinNetFetchResponse;
				try {
					res = await this.transport.fetch(easy.url, { method, headers, body });
				} catch {
					returnStdcall(cpu, CURLE_COULDNT_CONNECT, 0);
					return true;
				}

				easy.responseCode = res.status;
				easy.responseBody = res.body;
				easy.responseContentType = '';
				for (const [k, v] of Object.entries(res.headers)) {
					if (k.toLowerCase() === 'content-type') {
						easy.responseContentType = v;
						break;
					}
				}

				if (easy.writeFunction !== 0 && res.body.byteLength > 0) {
					const tmpBuf = mem.heapAlloc(res.body.byteLength, false);
					mem.writeBytes(tmpBuf, res.body);
					let written = 0;
					try {
						written = cpu.callGuestCdecl(
							easy.writeFunction,
							[tmpBuf, 1, res.body.byteLength, easy.writeData],
							onHleThunk,
						) >>> 0;
					} finally {
						mem.heapFree(tmpBuf);
					}
					if (written !== res.body.byteLength) {
						returnStdcall(cpu, CURLE_WRITE_ERROR, 0);
						return true;
					}
				}

				returnStdcall(cpu, CURLE_OK, 0);
				return true;
			}

			case 'curl_easy_getinfo': {
				const handleId = readArg(cpu, 0);
				const info = readArg(cpu, 1) >>> 0;
				const outPtr = readArg(cpu, 2);
				const easy = this.curlHandles.get(handleId);
				if (!easy || outPtr === 0) {
					returnStdcall(cpu, CURLE_BAD_FUNCTION_ARGUMENT, 0);
					return true;
				}
				if (info === CURLINFO_RESPONSE_CODE) {
					mem.writeU32(outPtr, easy.responseCode >>> 0);
				} else if (info === CURLINFO_CONTENT_TYPE) {
					const ptr = easy.responseContentType.length > 0
						? mem.allocStaticStringA(easy.responseContentType)
						: 0;
					mem.writeU32(outPtr, ptr);
				} else if (info === CURLINFO_SIZE_DOWNLOAD_T) {
					mem.writeU64(outPtr, BigInt(easy.responseBody.byteLength));
				} else {
					mem.writeU32(outPtr, 0);
				}
				returnStdcall(cpu, CURLE_OK, 0);
				return true;
			}

			case 'curl_easy_cleanup': {
				const handleId = readArg(cpu, 0);
				this.curlHandles.delete(handleId);
				returnStdcall(cpu, 0, 0);
				return true;
			}

			case 'curl_easy_strerror': {
				const code = readArg(cpu, 0) | 0;
				let addr = this.curlErrorStrAddrs.get(code);
				if (addr === undefined) {
					const text = CURL_ERROR_STRINGS[code] ?? `libcurl error ${code}`;
					addr = mem.allocStaticStringA(text);
					this.curlErrorStrAddrs.set(code, addr);
				}
				returnStdcall(cpu, addr, 0);
				return true;
			}

			case 'curl_slist_append': {
				const listPtr = readArg(cpu, 0);
				const strPtr = readArg(cpu, 1);
				if (strPtr === 0) {
					returnStdcall(cpu, listPtr, 0);
					return true;
				}
				const text = mem.readCString(strPtr);
				const dupPtr = mem.heapAlloc(text.length + 1, true);
				mem.writeCString(dupPtr, text);
				const nodePtr = mem.heapAlloc(8, true);
				mem.writeU32(nodePtr, dupPtr);
				mem.writeU32((nodePtr + 4) >>> 0, 0);
				this.curlSlistNodes.add(nodePtr);

				if (listPtr === 0) {
					returnStdcall(cpu, nodePtr, 0);
					return true;
				}
				let tail = listPtr;
				let guard = 0;
				while (guard++ < 1024) {
					const next = mem.readU32((tail + 4) >>> 0);
					if (next === 0) break;
					tail = next;
				}
				mem.writeU32((tail + 4) >>> 0, nodePtr);
				returnStdcall(cpu, listPtr, 0);
				return true;
			}

			case 'curl_slist_free_all': {
				let cur = readArg(cpu, 0);
				let guard = 0;
				while (cur !== 0 && guard++ < 1024) {
					const dataPtr = mem.readU32(cur);
					const next = mem.readU32((cur + 4) >>> 0);
					if (this.curlSlistNodes.delete(cur)) {
						if (dataPtr !== 0) mem.heapFree(dataPtr);
						mem.heapFree(cur);
					}
					cur = next;
				}
				returnStdcall(cpu, 0, 0);
				return true;
			}

			default:
				return false;
		}
	}
}

export { INVALID_SOCKET, SOCKET_ERROR };
