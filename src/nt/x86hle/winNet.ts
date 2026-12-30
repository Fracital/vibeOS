// Win32 networking HRT for winhttp.dll, wininet.dll, ws2_32.dll, wsock32.dll,
// dnsapi.dll, iphlpapi.dll, and libcurl.dll.
// Uses a pluggable WinNetTransport so browser runs can route through stompFetch / Wisp
// while Node and unit tests default to globalThis.fetch or a mock transport.

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';
import {
	WISP_SEND_BUFFER_LIMIT,
	createLoopbackPair,
	defaultHeadlessWinNetStreamOpener,
	defaultWinNetStreamOpener,
	wrapLoopbackConnectionAsWinNetStream,
	type WinNetStream,
	type WinNetStreamOpener,
} from './wispStream';
import {
	sharedHostsTable,
	sharedLoopbackRouter,
	type HostsTable,
	type LoopbackBindingHandle,
	type LoopbackRouter,
} from '../../dom/holyWispClient';
import { hotWininetCrackUrl } from './vibeHotBridges';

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
const WINHTTP_FLAG_ASYNC = 0x1000_0000;
const WINHTTP_OPTION_CONTEXT_VALUE = 45;
const WINHTTP_CALLBACK_STATUS_HANDLE_CLOSING = 0x0000_0800;
const WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE = 0x0002_0000;
const WINHTTP_CALLBACK_STATUS_DATA_AVAILABLE = 0x0004_0000;
const WINHTTP_CALLBACK_STATUS_READ_COMPLETE = 0x0008_0000;
const WINHTTP_CALLBACK_STATUS_WRITE_COMPLETE = 0x0010_0000;
const WINHTTP_CALLBACK_STATUS_REQUEST_ERROR = 0x0020_0000;
const WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE = 0x0040_0000;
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

const POLLERR = 0x0001;
const POLLHUP = 0x0002;
const POLLNVAL = 0x0004;
const POLLWRNORM = 0x0010;
const POLLRDNORM = 0x0100;
const POLLRDBAND = 0x0200;

const FD_READ = 0x0001;
const FD_WRITE = 0x0002;
const FD_CONNECT = 0x0010;
const FD_CLOSE = 0x0020;

const WSA_WAIT_EVENT_0 = 0x0000_0000;
const WSA_WAIT_TIMEOUT = 0x0000_0102;
const WSA_WAIT_FAILED = 0xffff_ffff;

const WSAEACCES = 10013;
const WSAEFAULT = 10014;
const WSAEINVAL = 10022;
const WSAEWOULDBLOCK = 10035;
const WSAEALREADY = 10037;
const WSAENOTSOCK = 10038;
const WSAEMSGSIZE = 10040;
const WSAEPROTONOSUPPORT = 10043;
const WSAESOCKTNOSUPPORT = 10044;
const WSAEOPNOTSUPP = 10045;
const WSAEAFNOSUPPORT = 10047;
const WSAEADDRINUSE = 10048;
const WSAEADDRNOTAVAIL = 10049;
const WSAENETDOWN = 10050;
const WSAECONNRESET = 10054;
const WSAEISCONN = 10056;
const WSAENOTCONN = 10057;
const WSAESHUTDOWN = 10058;
const WSAETIMEDOUT = 10060;
const WSAECONNREFUSED = 10061;
const WSAEHOSTUNREACH = 10065;
const WSA_IO_PENDING = 997;
const WSA_IO_INCOMPLETE = 996;
const WSA_WAIT_IO_COMPLETION = 0xc0;
const WSAHOST_NOT_FOUND = 11001;
const WSANO_DATA = 11004;

const SOCK_RAW = 3;
const SOL_SOCKET = 0xffff;
const SO_ACCEPTCONN = 0x0002;
const SO_REUSEADDR = 0x0004;
const SO_BROADCAST = 0x0020;
const SO_LINGER = 0x0080;
const SO_DONTLINGER = (~SO_LINGER) >>> 0;
const SO_SNDBUF = 0x1001;
const SO_RCVBUF = 0x1002;
const SO_SNDTIMEO = 0x1005;
const SO_RCVTIMEO = 0x1006;
export const DEFAULT_SOCKET_TIMEOUT_MS = 120_000;

export function getDefaultSocketTimeoutMs(): number {
	const nodeProc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
	const envRaw = nodeProc?.env?.SOCKET_TIMEOUT_MS;
	const globalRaw = (globalThis as { __VIBE_SOCKET_TIMEOUT_MS?: unknown }).__VIBE_SOCKET_TIMEOUT_MS;
	const raw = envRaw ?? (globalRaw !== undefined ? String(globalRaw) : undefined);
	if (raw !== undefined) {
		const parsed = Number(raw);
		if (Number.isFinite(parsed) && parsed > 0) return Math.trunc(parsed);
	}
	return DEFAULT_SOCKET_TIMEOUT_MS;
}
const SO_ERROR = 0x1007;
const SO_TYPE = 0x1008;
const SO_EXCLUSIVEADDRUSE = (~SO_REUSEADDR) >>> 0;
const SO_CONNECT_TIME = 0x700c;
const IPPROTO_IP = 0;
const IP_MULTICAST_IF = 9;
const IP_ADD_MEMBERSHIP = 12;
const DEFAULT_SOCKET_BUFFER = 65536;
const MAX_UDP_PAYLOAD = 65507;
// what one socket buffers from the relay ahead of recv; past it the stream (and its 0xE2 window)
// holds the rest, so an app that never reads stops the sender instead of growing the page
const RECV_PULL_LIMIT = 256 * 1024;
// FD_SETSIZE is a compile-time define; programs built with 1024 (Python, libevent) pass bigger sets
const MAX_FD_SET = 1024;
const SIOCATMARK = 0x4004_7307;

const MSG_OOB = 0x01;
const MSG_PARTIAL = 0x8000;

const FD_ACCEPT = 0x0008;
const FD_CONNECT_BIT = 4;
const FD_CLOSE_BIT = 5;

// Wisp close reasons: 0x02 voluntary, 0x03 network error, 0x41 invalid, 0x42 unreachable (also a
// name the relay could not resolve), 0x43 no response, 0x44 refused, 0x47 transfer timeout,
// 0x48 blocked by relay policy, 0x49 throttled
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

export const ROBLOX_HOST_REWRITE_TARGET = 'roblox.int.eli.gift';

export const ROBLOX_EXPLICIT_HOST_REWRITES: Readonly<Record<string, string>> = {
	'apis.roblox.com': ROBLOX_HOST_REWRITE_TARGET,
	'games.roblox.com': ROBLOX_HOST_REWRITE_TARGET,
	'apis.roblox.int.eli.gift': ROBLOX_HOST_REWRITE_TARGET,
	'games.roblox.int.eli.gift': ROBLOX_HOST_REWRITE_TARGET,
	'apis.roblox.in.net': ROBLOX_HOST_REWRITE_TARGET,
	'games.roblox.in.net': ROBLOX_HOST_REWRITE_TARGET,
};

export function rewriteWinNetHost(rawHost: string): string {
	const host = rawHost.trim().toLowerCase();
	if (!host) return rawHost;
	if (host in ROBLOX_EXPLICIT_HOST_REWRITES) {
		return ROBLOX_EXPLICIT_HOST_REWRITES[host];
	}
	if (
		host === 'roblox.com' ||
		host.endsWith('.roblox.com') ||
		host.endsWith('.roblox.int.eli.gift') ||
		host === 'roblox.in.net' ||
		host.endsWith('.roblox.in.net')
	) {
		return ROBLOX_HOST_REWRITE_TARGET;
	}
	return rawHost;
}

export function rewriteWinNetStreamHost(rawHost: string, port: number): string {
	const host = rawHost.trim().toLowerCase();
	if (!host) return rawHost;
	// Raw TLS streams carry the guest's original SNI and validate the peer cert
	// against it; redirecting *.roblox.com to roblox.int.eli.gift fails TLS
	// hostname verification (the relay returns CN=holywisp.fracit.al for unknown
	// SNI) and returns HTML instead of clientsettingscdn.roblox.com JSON.
	if (TLS_PACED_PORTS.has(port) && (host === 'roblox.com' || host.endsWith('.roblox.com'))) {
		return rawHost;
	}
	return rewriteWinNetHost(rawHost);
}

export function rewriteWinNetUrl(rawUrl: string): string {
	try {
		const parsed = new URL(rawUrl);
		const rewritten = rewriteWinNetHost(parsed.hostname);
		if (rewritten !== parsed.hostname) {
			parsed.hostname = rewritten;
			return parsed.toString();
		}
	} catch {
		// Leave non-URL strings unchanged
	}
	return rawUrl;
}

let winNetDebugSeq = 0;

function isWinNetDebugEnabled(): boolean {
	try {
		if ((globalThis as { __VIBEOS_WINNET_DEBUG__?: unknown }).__VIBEOS_WINNET_DEBUG__) return true;
		const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
		if (proc?.env?.VIBEOS_WINNET_DEBUG === '1') return true;
	} catch {
		// ignore
	}
	return false;
}

export function createFetchWinNetTransport(
	fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
): WinNetTransport {
	return {
		async fetch(url: string, init?: WinNetFetchInit): Promise<WinNetFetchResponse> {
			const targetUrl = rewriteWinNetUrl(url);
			const debug = isWinNetDebugEnabled();
			const seq = debug ? ++winNetDebugSeq : 0;
			const method = init?.method ?? 'GET';
			let reqHeaders = init?.headers;
			if (targetUrl !== url && reqHeaders) {
				const cleaned: Record<string, string> = {};
				for (const [k, v] of Object.entries(reqHeaders)) {
					if (k.toLowerCase() !== 'host') cleaned[k] = v;
				}
				reqHeaders = cleaned;
			}
			const reqInit: RequestInit = {
				method,
				headers: reqHeaders,
			};
			if (init?.body && init.body.byteLength > 0) {
				reqInit.body = new Uint8Array(init.body);
			}
			const res = await fetchFn(targetUrl, reqInit);
			const headers: Record<string, string> = {};
			res.headers.forEach((value, key) => {
				headers[key] = value;
			});
			const buf = new Uint8Array(await res.arrayBuffer());
			if (debug) {
				const ct = headers['content-type'] ?? '';
				const preview = new TextDecoder().decode(buf.subarray(0, 240)).replace(/\s+/g, ' ');
				console.info(
					`[winNet #${seq} ${new Date().toISOString()}] ${method} ${targetUrl} -> ${res.status} ct="${ct}" (${buf.byteLength}B) ${preview}`,
				);
			}
			return {
				status: res.status,
				statusText: res.statusText || defaultStatusText(res.status),
				headers,
				body: buf,
			};
		},
	};
}

// Ports that the plaintext HTTP/1.x fetch bridge (tryBridgeHttpSocket) can serve when no raw
// stream opener is available. TLS ports (443, 8443) and arbitrary binary TCP ports must fail
// connect() instead of faking sock.connected = true with sock.stream = null.
const FETCH_BRIDGE_HTTP_PORTS = new Set([80, 3000, 5000, 8000, 8008, 8080, 8888]);
// Outbound TLS ports where guest-emulated OpenSSL handshakes (up to 10-50 s each under interp-only
// WasmHleEngine on a single curl_multi thread under host load) must be paced so N concurrent
// connect() calls do not start N remote 120 s server handshake timers simultaneously and trip
// WSAECONNRESET before later sockets send ClientFinished.
const TLS_PACED_PORTS = new Set([443, 8443]);
export const TLS_HANDSHAKE_SLOT_TIMEOUT_MS = 120_000;

export function createDefaultWinNetTransport(): WinNetTransport {
	const base = createFetchWinNetTransport((url, init) => globalThis.fetch(url, init));
	const openStream = defaultHeadlessWinNetStreamOpener();
	return openStream ? { ...base, openStream } : base;
}

// WinHttpSetStatusCallback state, on any WinHTTP handle; children without one use their parent's
interface NetCallbackFields {
	statusCallback?: number;
	notifyFlags?: number;
}

interface NetSessionHandle extends NetCallbackFields {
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

interface NetConnectHandle extends NetCallbackFields {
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

interface NetRequestHandle extends NetCallbackFields {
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
	sentAny?: boolean;
	// Edge-triggered wakeup flag for waitAnyActiveStream() once connect() settles to writable
	connectWakePending?: boolean;
	bound: boolean;
	listening: boolean;
	// accepted connections waiting for accept()
	backlog: GuestSocket[];
	backlogMax: number;
	// a non-blocking connect() that returned WSAEWOULDBLOCK and has not settled yet
	connecting: boolean;
	// Queued outbound TLS connect waiting for an earlier socket's TLS handshake to finish
	deferredConnect?: { opener: WinNetStreamOpener; targetHost: string; port: number };
	// SO_ERROR: the error a failed non-blocking connect left behind
	pendingError: number;
	// FD_CONNECT, FD_WRITE and FD_CLOSE are edge events in Winsock: reported once, re-armed only by
	// connect, a send that hit WSAEWOULDBLOCK, or nothing (FD_CLOSE). Level reporting here made
	// event loops waiting on FD_READ|FD_WRITE spin at full speed
	writeArmed: boolean;
	closeReported: boolean;
	// WSAAsyncSelect: window, message, mask, and the events posted and not yet re-enabled
	asyncHwnd: number;
	asyncMsg: number;
	asyncMask: number;
	asyncPosted: number;
	overlapped: boolean;
	// loopback UDP datagrams addressed to this socket's bound port
	udpInbox: Array<{ data: Uint8Array; ip: number; port: number }>;
	// pending overlapped WSARecv/WSARecvFrom, completed in order as data arrives
	pendingRecvs: PendingOverlappedRecv[];
	waiters: Array<() => void>;
	connectedAt: number;
	// shutdown(SD_RECEIVE) by the app, which makes recv fail; shutdownRecv alone is the remote EOF
	localShutRecv: boolean;
	// unified LoopbackRouter binding for 127.0.0.1 / ::1 / wildcard listeners
	loopbackBinding?: LoopbackBindingHandle;
	localIp6?: string;
}

interface PendingOverlappedRecv {
	buffers: Array<{ ptr: number; len: number }>;
	overlapped: number;
	completionRoutine: number;
	flagsPtr: number;
	fromPtr: number;
	fromLenPtr: number;
	mem: GuestMemory;
}

interface QueuedCompletionRoutine {
	routine: number;
	error: number;
	bytes: number;
	overlapped: number;
	flags: number;
}

// what the host process gives the network engine: message posting for WSAAsyncSelect, kernel
// events for WSAEventSelect and OVERLAPPED.hEvent handles it did not create, completion ports,
// and parking a cooperative guest thread instead of blocking the whole process on a recv
export interface WinNetHostHooks {
	postMessage?(hwnd: number, msg: number, wParam: number, lParam: number): void;
	setEvent?(handle: number): boolean;
	resetEvent?(handle: number): boolean;
	// queues a completion packet when the socket is bound to an I/O completion port
	postCompletion?(socket: number, bytes: number, overlapped: number): boolean;
	// true when the current guest thread was parked; the call then runs again later
	yieldThread?(): boolean;
	threadId?(): number;
	now?(): number;
	// non-blocking poll of a kernel event handle passed to WSAWaitForMultipleEvents
	pollEvent?(handle: number): Promise<boolean>;
	// Optional scheduler wakeup fired from notifySocket() when a socket settles connect,
	// receives data, drains its send buffer, or closes. Called with each threadId parked in
	// blockOn() on that socket, or threadId=0 as a broadcast I/O-ready hint when no thread was
	// parked yet. Defaults to a no-op when omitted.
	wakeParkedThread?(threadId: number, socket: number): void;
}

interface Waitable {
	waiters: Array<() => void>;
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

// getservbyname/getservbyport answers: name, port, protocol
const WELL_KNOWN_SERVICES: ReadonlyArray<readonly [string, number, 'tcp' | 'udp' | 'both']> = [
	['echo', 7, 'both'],
	['ftp-data', 20, 'tcp'],
	['ftp', 21, 'tcp'],
	['ssh', 22, 'tcp'],
	['telnet', 23, 'tcp'],
	['smtp', 25, 'tcp'],
	['domain', 53, 'both'],
	['bootps', 67, 'udp'],
	['tftp', 69, 'udp'],
	['gopher', 70, 'tcp'],
	['finger', 79, 'tcp'],
	['http', 80, 'tcp'],
	['www', 80, 'tcp'],
	['pop3', 110, 'tcp'],
	['nntp', 119, 'tcp'],
	['ntp', 123, 'udp'],
	['imap', 143, 'tcp'],
	['snmp', 161, 'udp'],
	['irc', 194, 'tcp'],
	['ldap', 389, 'tcp'],
	['https', 443, 'tcp'],
	['submission', 587, 'tcp'],
	['imaps', 993, 'tcp'],
	['pop3s', 995, 'tcp'],
	['socks', 1080, 'tcp'],
];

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

	exportSyntheticDnsMap(): Array<[number, string]> {
		return [...this.ipToHost.entries()];
	}

	importSyntheticDnsMap(entries: ReadonlyArray<[number, string]> | undefined): void {
		if (!entries) return;
		for (const [ip, host] of entries) {
			this.ipToHost.set(ip >>> 0, host);
		}
	}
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

	private readonly relayStreams: WinNetStreamOpener | null;
	private hooks: WinNetHostHooks = {};
	// deadline of a blocking call a parked cooperative thread keeps re-running, per thread and call
	private readonly parkedCalls = new Map<string, { deadline: number; seen: number }>();
	private readonly completionQueue: QueuedCompletionRoutine[] = [];
	// the Winsock error of a finished overlapped operation, for WSAGetOverlappedResult
	private readonly overlappedErrors = new Map<number, number>();
	// non-blocking senders that hit WSAEWOULDBLOCK and wait for FD_WRITE
	private readonly wantWrite = new Set<GuestSocket>();
	// cooperative guest thread IDs currently parked in blockOn() waiting on each socket/waitable
	private readonly sockParkedThreads = new WeakMap<Waitable, Set<number>>();
	private serventBufAddr = 0;
	// woken by WSASetEvent and every socket event, for WSAWaitForMultipleEvents on bare events
	private readonly eventPulse: Waitable = { waiters: [] };
	// Outbound TLS handshake pacing: one remote TLS handshake on the wire at a time so emulated
	// OpenSSL cert/ECDHE verification does not trip remote 10 s handshake idle timeouts.
	private activeTlsHandshakeSocket: GuestSocket | null = null;
	private activeTlsHandshakeTimer: ReturnType<typeof setTimeout> | null = null;
	private readonly tlsHandshakeQueue: GuestSocket[] = [];
	private lastIsX64 = false;

	constructor(transport?: WinNetTransport) {
		this.transport = transport ?? createDefaultWinNetTransport();
		// Explicit fetch-only mock transports in headless Node keep using the HTTP bridge;
		// browser transports and default headless callers get the default stream opener.
		this.relayStreams = transport === undefined || typeof location !== 'undefined' ? defaultWinNetStreamOpener() : null;
	}

	setHostHooks(hooks: WinNetHostHooks): void {
		this.hooks = hooks;
	}

	hasActiveStreams(): boolean {
		for (const sock of this.sockets.values()) {
			if (sock.connecting) return true;
			if (sock.stream && !sock.stream.closed) return true;
			if (sock.udpStreams) {
				for (const u of sock.udpStreams.values()) {
					if (!u.closed) return true;
				}
			}
		}
		return false;
	}

	async waitAnyActiveStream(timeoutMs: number): Promise<boolean> {
		const waits: Promise<boolean>[] = [];
		let clamped = Math.max(1, Math.min(timeoutMs, 200));
		for (const sock of this.sockets.values()) {
			const stream = sock.stream;
			if (stream) {
				if (sock.connecting) {
					if (stream.established || stream.closed) {
						this.settleConnect(sock);
						sock.connectWakePending = false;
						return true;
					}
					waits.push(
						stream.waitEstablished(clamped).then(() => {
							if (stream.established || stream.closed) {
								this.settleConnect(sock);
								sock.connectWakePending = false;
								return true;
							}
							return false;
						}),
					);
				} else if (!stream.closed) {
					if (stream.available > 0) return true;
					// A freshly connected socket is writable immediately and awaits the guest's first
					// write (e.g. TLS ClientHello). Wake once immediately so onCondWait does not sleep
					// 150 ms on waitReadable() while the server waits for the client to speak first.
					if (sock.connectWakePending && this.isWritable(sock)) {
						sock.connectWakePending = false;
						return true;
					}
					if (sock.sendBuf.byteLength > 0 && this.isWritable(sock)) return true;
					const limit = this.sendLimit(sock);
					if (stream.bufferedAmount >= limit) {
						waits.push(
							stream.waitWritable(clamped).then(() => stream.bufferedAmount < limit || stream.closed),
						);
					} else {
						const waitMs = !sock.sentAny ? Math.min(clamped, 10) : clamped;
						if (waitMs < clamped) clamped = waitMs;
						waits.push(stream.waitReadable(waitMs).then(() => stream.available > 0 || stream.closed));
					}
				} else if (!sock.closeReported && (stream.available > 0 || this.recvHeld(sock) > 0)) {
					return true;
				}
			}
			if (sock.udpStreams) {
				for (const u of sock.udpStreams.values()) {
					if (u.closed) continue;
					if (u.available > 0) return true;
					waits.push(u.waitReadable(clamped).then(() => u.available > 0 || u.closed));
				}
			}
		}
		if (waits.length === 0) return false;
		let timer: ReturnType<typeof setTimeout> | null = null;
		const timeoutPromise = new Promise<boolean>((resolve) => {
			timer = setTimeout(() => resolve(false), clamped);
		});
		try {
			return await Promise.race([...waits, timeoutPromise]);
		} finally {
			if (timer) clearTimeout(timer);
		}
	}

	private nowMs(): number {
		return this.hooks.now?.() ?? Date.now();
	}

	private streamOpener(): WinNetStreamOpener | null {
		return this.transport.openStream ?? this.relayStreams;
	}

	private newSocket(af: number, type: number, protocol: number): GuestSocket {
		const handle = this.nextSocketHandle;
		this.nextSocketHandle = (this.nextSocketHandle + 4) >>> 0;
		const sock: GuestSocket = {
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
			localPort: 0,
			shutdownRecv: false,
			shutdownSend: false,
			eventHandle: 0,
			eventMask: 0,
			connectEventPending: false,
			options: new Map(),
			sendBuf: new Uint8Array(0),
			recvBuf: new Uint8Array(0),
			recvOffset: 0,
			bound: false,
			listening: false,
			backlog: [],
			backlogMax: 0,
			connecting: false,
			pendingError: 0,
			writeArmed: false,
			closeReported: false,
			asyncHwnd: 0,
			asyncMsg: 0,
			asyncMask: 0,
			asyncPosted: 0,
			overlapped: false,
			udpInbox: [],
			pendingRecvs: [],
			waiters: [],
			connectedAt: 0,
			localShutRecv: false,
		};
		this.sockets.set(handle, sock);
		return sock;
	}

	// an ephemeral port no other socket holds, from the IANA dynamic range like Vista and later
	private ephemeralPort(): number {
		for (let tries = 0; tries < 16384; tries++) {
			const port = 49152 + ((this.nextEphemeral++) & 0x3fff);
			if (!this.portInUse(port, SOCK_STREAM) && !this.portInUse(port, SOCK_DGRAM)) return port;
		}
		return 0;
	}
	private nextEphemeral = 0;

	private portInUse(port: number, type: number, except?: GuestSocket): GuestSocket | null {
		for (const s of this.sockets.values()) {
			if (s !== except && s.bound && s.localPort === port && s.type === type) return s;
		}
		return null;
	}

	private ensureBound(sock: GuestSocket): void {
		if (sock.bound) return;
		sock.localPort = this.ephemeralPort();
		sock.bound = true;
	}

	private optInt(sock: GuestSocket, level: number, name: number, fallback = 0): number {
		const v = sock.options.get(`${level}:${name}`);
		if (!v || v.byteLength === 0) return fallback;
		if (v.byteLength < 4) return v[0];
		return new DataView(v.buffer, v.byteOffset, v.byteLength).getUint32(0, true);
	}

	// 127.0.0.0/8, the adapter address and 0.0.0.0 all reach sockets in this page
	private isLocalIp(netIp: number): boolean {
		return (netIp & 0xff) === 127 || netIp === parseIpv4ToNetOrder(VIBE_ADAPTER_IPV4) || netIp === 0;
	}

	// moves what the relay delivered into recvBuf, so recv, FIONREAD, select, WSAPoll and the
	// event objects all see one buffer; a closed stream becomes shutdownRecv (FD_CLOSE, EOF).
	// It stops at RECV_PULL_LIMIT so the stream's credit window, not this buffer, absorbs a
	// sender faster than the app
	private pullStream(sock: GuestSocket): void {
		const s = sock.stream;
		if (!s) return;
		const held = sock.recvBuf.byteLength - sock.recvOffset;
		if (s.available > 0 && held < RECV_PULL_LIMIT) {
			const data = s.read(Math.min(s.available, RECV_PULL_LIMIT - held));
			if (data) {
				sock.recvBuf = held > 0 ? concatUint8Arrays([sock.recvBuf.subarray(sock.recvOffset), data]) : data;
				sock.recvOffset = 0;
				sock.receivedAny = true;
			}
		}
		if (s.closed && s.available === 0) sock.shutdownRecv = true;
	}

	private recvHeld(sock: GuestSocket): number {
		return Math.max(0, sock.recvBuf.byteLength - sock.recvOffset) + (sock.stream?.available ?? 0);
	}

	private udpStreamFor(sock: GuestSocket, opener: WinNetStreamOpener, host: string, port: number): WinNetStream {
		sock.udpStreams ??= new Map();
		const targetHost = rewriteWinNetHost(host);
		const key = `${targetHost}:${port}`;
		let u = sock.udpStreams.get(key);
		if (!u || u.closed) {
			u = opener(targetHost, port, 'udp');
			u.onReadable = () => this.notifySocket(sock);
			sock.udpStreams.set(key, u);
		}
		return u;
	}

	// the Winsock error a relay close reason stands for
	private streamErrorFor(sock: GuestSocket): number {
		const s = sock.stream;
		if (!s || !s.closed || s.closeReason === WISP_CLOSE_VOLUNTARY) return 0;
		const opened = s.established && (sock.receivedAny || s.closeReason === 0x03 || s.closeReason === 0x47 || s.closeReason === 0x01);
		if (opened || (sock.receivedAny && !s.established)) return WSAECONNRESET;
		switch (s.closeReason) {
			case 0x41:
				return WSAEADDRNOTAVAIL;
			case 0x42:
				return WSAEHOSTUNREACH;
			case 0x43:
			case 0x47:
				return WSAETIMEDOUT;
			case 0x48:
				return WSAEACCES;
			case 0x03:
				return WSAENETDOWN;
			default:
				return WSAECONNREFUSED;
		}
	}

	// connect() outcome so far: 0 connected, WSAEWOULDBLOCK still pending, or the error
	private connectStatus(sock: GuestSocket): number {
		if (sock.deferredConnect) return WSAEWOULDBLOCK;
		const s = sock.stream;
		if (!s) return sock.pendingError || 0;
		if (s.closed && !s.established) return this.streamErrorFor(sock) || WSAECONNREFUSED;
		return s.established ? 0 : WSAEWOULDBLOCK;
	}

	private openDeferredTlsSocket(sock: GuestSocket): void {
		const pending = sock.deferredConnect;
		if (!pending) return;
		sock.deferredConnect = undefined;
		this.activeTlsHandshakeSocket = sock;
		if (this.activeTlsHandshakeTimer) clearTimeout(this.activeTlsHandshakeTimer);
		const timer = setTimeout(() => this.releaseTlsHandshakeSlot(sock), TLS_HANDSHAKE_SLOT_TIMEOUT_MS);
		(timer as unknown as { unref?: () => void }).unref?.();
		this.activeTlsHandshakeTimer = timer;
		sock.stream?.close();
		const stream = pending.opener(pending.targetHost, pending.port, 'tcp');
		sock.stream = stream;
		stream.onReadable = () => this.notifySocket(sock);
		this.settleConnect(sock);
		if (!sock.connecting) {
			this.notifySocket(sock);
		}
	}

	private startOrQueueTlsConnect(sock: GuestSocket, opener: WinNetStreamOpener, targetHost: string, port: number): void {
		if (!TLS_PACED_PORTS.has(port)) {
			sock.stream?.close();
			const stream = opener(targetHost, port, 'tcp');
			sock.stream = stream;
			stream.onReadable = () => this.notifySocket(sock);
			return;
		}
		sock.connecting = true;
		sock.deferredConnect = { opener, targetHost, port };
		if (this.activeTlsHandshakeSocket === null) {
			this.openDeferredTlsSocket(sock);
		} else {
			this.tlsHandshakeQueue.push(sock);
		}
	}

	private releaseTlsHandshakeSlot(sock: GuestSocket): void {
		const qIdx = this.tlsHandshakeQueue.indexOf(sock);
		if (qIdx >= 0) {
			this.tlsHandshakeQueue.splice(qIdx, 1);
			sock.deferredConnect = undefined;
		}
		if (this.activeTlsHandshakeSocket !== sock) return;
		this.activeTlsHandshakeSocket = null;
		if (this.activeTlsHandshakeTimer) {
			clearTimeout(this.activeTlsHandshakeTimer);
			this.activeTlsHandshakeTimer = null;
		}
		while (this.tlsHandshakeQueue.length > 0) {
			const next = this.tlsHandshakeQueue.shift()!;
			if (next.deferredConnect && this.sockets.has(next.handle)) {
				this.openDeferredTlsSocket(next);
				return;
			}
		}
	}

	// a pending non-blocking connect settles once the relay confirmed or refused the stream
	private settleConnect(sock: GuestSocket): void {
		if (!sock.connecting) return;
		const st = this.connectStatus(sock);
		if (st === WSAEWOULDBLOCK) return;
		sock.connecting = false;
		sock.connectEventPending = true;
		if (st === 0) {
			sock.connected = true;
			sock.writeArmed = true;
			sock.connectWakePending = true;
			sock.connectedAt = this.nowMs();
		} else {
			sock.pendingError = st;
			sock.connected = false;
		}
	}

	// something changed on the socket: wake blocked calls, signal its event, post its messages and
	// complete overlapped receives that can now finish
	private notifySocket(sock: GuestSocket): void {
		this.settleConnect(sock);
		if (this.activeTlsHandshakeSocket === sock && !sock.connecting && (!sock.connected || sock.stream?.closed)) {
			this.releaseTlsHandshakeSlot(sock);
		}
		// FD_WRITE comes back once a send that hit WSAEWOULDBLOCK finds room again
		if (this.wantWrite.has(sock) && (!sock.stream || sock.stream.closed || sock.stream.bufferedAmount < this.sendLimit(sock))) {
			this.wantWrite.delete(sock);
			sock.writeArmed = true;
		}
		const w = sock.waiters.splice(0);
		for (const fn of w) fn();
		const wake = this.hooks.wakeParkedThread;
		if (wake) {
			const parked = this.sockParkedThreads.get(sock);
			if (parked && parked.size > 0) {
				const tids = [...parked];
				parked.clear();
				for (const tid of tids) wake(tid, sock.handle);
			} else {
				wake(0, sock.handle);
			}
		}
		if (sock.pendingRecvs.length > 0) this.completePendingRecvs(sock);
		this.signalSocketEvent(sock);
		this.postAsyncSelect(sock);
	}

	private signalSocketEvent(sock: GuestSocket): void {
		if (sock.eventHandle === 0) return;
		if ((this.computeSocketNetworkEvents(sock) & sock.eventMask) === 0) return;
		const ev = this.wsaEvents.get(sock.eventHandle);
		if (ev) ev.signaled = true;
		else this.hooks.setEvent?.(sock.eventHandle);
		this.pulseEvents();
	}

	// WSAAsyncSelect posts each selected event once; recv, send, accept re-enable theirs
	private postAsyncSelect(sock: GuestSocket): void {
		if (sock.asyncHwnd === 0 || sock.asyncMask === 0 || !this.hooks.postMessage) return;
		const active = this.computeSocketNetworkEvents(sock, false) & sock.asyncMask & ~sock.asyncPosted;
		for (const bit of [FD_CONNECT, FD_ACCEPT, FD_WRITE, FD_READ, FD_CLOSE]) {
			if ((active & bit) === 0) continue;
			sock.asyncPosted |= bit;
			let err = 0;
			if (bit === FD_CONNECT) {
				err = sock.pendingError;
				sock.connectEventPending = false;
			}
			if (bit === FD_WRITE) sock.writeArmed = false;
			if (bit === FD_CLOSE) {
				err = this.streamErrorFor(sock);
				sock.closeReported = true;
			}
			// WSAMAKESELECTREPLY(event, error)
			this.hooks.postMessage(sock.asyncHwnd, sock.asyncMsg, sock.handle, ((err & 0xffff) << 16 | bit) >>> 0);
		}
	}

	private reenableAsync(sock: GuestSocket, bits: number): void {
		if (sock.asyncHwnd === 0) return;
		sock.asyncPosted &= ~bits;
		this.postAsyncSelect(sock);
	}

	// blocks the calling guest thread until a socket changes, or timeoutMs passes (-1 = no limit)
	private pulseEvents(): void {
		const w = this.eventPulse.waiters.splice(0);
		for (const fn of w) fn();
	}

	private waitSockets(socks: Waitable[], timeoutMs: number): Promise<void> {
		if (timeoutMs === 0) return Promise.resolve();
		return new Promise((resolve) => {
			let timer: ReturnType<typeof setTimeout> | null = null;
			const done = (): void => {
				if (timer !== null) clearTimeout(timer);
				for (const s of socks) {
					const i = s.waiters.indexOf(done);
					if (i >= 0) s.waiters.splice(i, 1);
				}
				resolve();
			};
			for (const s of socks) s.waiters.push(done);
			if (timeoutMs > 0) timer = setTimeout(done, timeoutMs);
			// nothing can wake a wait on no socket: an infinite one would hang the thread for good
			else if (socks.length === 0) timer = setTimeout(done, 0);
		});
	}

	// one step of a blocking call: parks a cooperative thread (the call re-runs later and the rest
	// of the process keeps going), or awaits on the main thread. Returns true when parked: the
	// caller then returns without popping its arguments. A timed-out wait returns false with the
	// deadline gone, and the caller reports the timeout from its re-check
	private async blockOn(fn: string, socks: Waitable[], timeoutMs: number): Promise<boolean> {
		if (timeoutMs === 0) return false;
		const effectiveTimeoutMs = timeoutMs < 0 ? getDefaultSocketTimeoutMs() : timeoutMs;
		const h = this.hooks;
		if (h.yieldThread) {
			const key = `${h.threadId?.() ?? 0}:${fn}`;
			const now = this.nowMs();
			let entry = this.parkedCalls.get(key);
			// a gap means this is a new call, not the parked one running again
			if (!entry || now - entry.seen > 2000) {
				entry = { deadline: now + effectiveTimeoutMs, seen: now };
				this.parkedCalls.set(key, entry);
			}
			entry.seen = now;
			if (now < entry.deadline) {
				const tid = h.threadId?.() ?? 0;
				for (const s of socks) {
					let set = this.sockParkedThreads.get(s);
					if (!set) {
						set = new Set();
						this.sockParkedThreads.set(s, set);
					}
					set.add(tid);
				}
				if (h.yieldThread()) return true;
			}
			this.parkedCalls.delete(key);
			if (now >= entry.deadline) return false;
		}
		await this.waitSockets(socks, effectiveTimeoutMs);
		return false;
	}

	private unpark(fn: string): void {
		if (this.parkedCalls.size === 0) return;
		this.parkedCalls.delete(`${this.hooks.threadId?.() ?? 0}:${fn}`);
	}

	// the remaining time of a parked call, so a re-run select or recv keeps its first deadline
	private parkedTimedOut(fn: string): boolean {
		const entry = this.parkedCalls.get(`${this.hooks.threadId?.() ?? 0}:${fn}`);
		return entry !== undefined && this.nowMs() >= entry.deadline;
	}

	// reads a WSABUF array (ULONG len, CHAR *buf) into a list (8-byte stride on x86, 16-byte on x64)
	private readWsaBufs(mem: GuestMemory, ptr: number, count: number, isX64 = this.lastIsX64): Array<{ ptr: number; len: number }> {
		const out: Array<{ ptr: number; len: number }> = [];
		const n = Math.min(count, 1024);
		const stride = isX64 ? 16 : 8;
		const bufOff = isX64 ? 8 : 4;
		for (let i = 0; i < n; i++) {
			const base = (ptr + i * stride) >>> 0;
			const len = mem.readU32(base);
			const buf = isX64 ? Number(mem.readU64((base + bufOff) >>> 0) & 0xffff_ffffn) >>> 0 : mem.readU32((base + bufOff) >>> 0);
			out.push({ ptr: buf, len });
		}
		return out;
	}

	private scatter(mem: GuestMemory, bufs: Array<{ ptr: number; len: number }>, data: Uint8Array): void {
		let off = 0;
		for (const b of bufs) {
			if (off >= data.byteLength) break;
			const take = Math.min(b.len, data.byteLength - off);
			if (take > 0 && b.ptr !== 0) mem.writeBytes(b.ptr, data.subarray(off, off + take));
			off += take;
		}
	}

	private gather(mem: GuestMemory, bufs: Array<{ ptr: number; len: number }>): Uint8Array {
		const parts: Uint8Array[] = [];
		for (const b of bufs) if (b.len > 0 && b.ptr !== 0) parts.push(mem.readBytes(b.ptr, b.len));
		return parts.length === 1 ? parts[0] : concatUint8Arrays(parts);
	}

	// finishes an overlapped operation: OVERLAPPED.Internal/InternalHigh, its event, the completion
	// port the socket is bound to, or the completion routine queued for the next alertable wait
	private completeOverlapped(
		mem: GuestMemory,
		sock: GuestSocket,
		overlapped: number,
		routine: number,
		error: number,
		bytes: number,
		flags: number,
	): void {
		const isX64 = this.lastIsX64;
		const hEventOff = isX64 ? 24 : 16;
		if (overlapped !== 0) {
			const status = error === 0 ? 0 : 0xc000_0001 >>> 0;
			if (isX64) {
				mem.writeU64(overlapped, BigInt(status));
				mem.writeU64((overlapped + 8) >>> 0, BigInt(bytes >>> 0));
				// WSAOVERLAPPED.Offset carries the flags for WSAGetOverlappedResult, as msafd does
				mem.writeU32((overlapped + 16) >>> 0, flags);
			} else {
				mem.writeU32(overlapped, status);
				mem.writeU32((overlapped + 4) >>> 0, bytes);
				mem.writeU32((overlapped + 8) >>> 0, flags);
			}
			const hEvent = isX64
				? Number(mem.readU64((overlapped + hEventOff) >>> 0) & 0xffff_ffffn) >>> 0
				: mem.readU32((overlapped + hEventOff) >>> 0);
			if (routine === 0 && hEvent !== 0) {
				const ev = this.wsaEvents.get(hEvent);
				if (ev) ev.signaled = true;
				else this.hooks.setEvent?.(hEvent);
				this.pulseEvents();
			}
		}
		if (routine !== 0) {
			this.completionQueue.push({ routine, error, bytes, overlapped, flags });
			return;
		}
		if (overlapped !== 0) {
			const hEvent = isX64
				? Number(mem.readU64((overlapped + hEventOff) >>> 0) & 0xffff_ffffn) >>> 0
				: mem.readU32((overlapped + hEventOff) >>> 0);
			if ((hEvent & 1) === 0) {
				this.hooks.postCompletion?.(sock.handle, bytes, overlapped);
			}
		}
	}

	get pendingCompletionRoutines(): number {
		return this.completionQueue.length;
	}

	// runs the completion routines queued for an alertable wait (SleepEx, WaitForSingleObjectEx,
	// WSAWaitForMultipleEvents with fAlertable); returns how many ran
	runCompletionRoutines(cpu: X86Cpu, onHleThunk?: (thunkAddr: number) => void): number {
		let ran = 0;
		while (this.completionQueue.length > 0) {
			const c = this.completionQueue.shift()!;
			cpu.callGuestStdcall(c.routine, [c.error, c.bytes, c.overlapped, c.flags], onHleThunk);
			ran++;
		}
		return ran;
	}

	// takes up to the buffers' size from the socket for an overlapped or scatter receive; null when
	// nothing is there yet. TCP returns 0 bytes at EOF
	private takeForRecv(
		sock: GuestSocket,
		total: number,
		peek: boolean,
	): { data: Uint8Array; ip: number; port: number; error: number } | null {
		if (sock.type === SOCK_DGRAM) {
			const d = this.takeDatagram(sock, total, peek);
			if (!d) return null;
			return { data: d.data, ip: d.ip, port: d.port, error: d.truncated ? WSAEMSGSIZE : 0 };
		}
		this.pullStream(sock);
		const held = sock.recvBuf.byteLength - sock.recvOffset;
		if (held > 0) {
			const n = Math.min(total, held);
			const data = sock.recvBuf.subarray(sock.recvOffset, sock.recvOffset + n);
			if (!peek) sock.recvOffset += n;
			return { data, ip: sock.remoteIp, port: sock.remotePort, error: 0 };
		}
		const err = this.streamErrorFor(sock);
		if (err !== 0) return { data: new Uint8Array(0), ip: 0, port: 0, error: err };
		if (sock.shutdownRecv || sock.stream?.closed) return { data: new Uint8Array(0), ip: 0, port: 0, error: 0 };
		return null;
	}

	// one datagram from the loopback inbox or a relay UDP stream; a datagram longer than max is cut
	// and the rest dropped, which recv reports as WSAEMSGSIZE like Windows
	private takeDatagram(
		sock: GuestSocket,
		max: number,
		peek: boolean,
	): { data: Uint8Array; ip: number; port: number; truncated: boolean } | null {
		if (sock.udpInbox.length > 0) {
			const d = peek ? sock.udpInbox[0] : sock.udpInbox.shift()!;
			return { data: d.data.subarray(0, Math.min(max, d.data.byteLength)), ip: d.ip, port: d.port, truncated: d.data.byteLength > max };
		}
		for (const u of sock.udpStreams?.values() ?? []) {
			if (u.available <= 0) continue;
			const full = u.read(0x7fff_ffff, peek);
			if (!full) continue;
			return {
				data: full.subarray(0, Math.min(max, full.byteLength)),
				ip: this.resolveHostToNetIp(u.host),
				port: u.port,
				truncated: full.byteLength > max,
			};
		}
		return null;
	}

	private hasDatagram(sock: GuestSocket): boolean {
		if (sock.udpInbox.length > 0) return true;
		for (const u of sock.udpStreams?.values() ?? []) if (u.available > 0) return true;
		return false;
	}

	private writeSockaddrIn(mem: GuestMemory, ptr: number, lenPtr: number, ip: number, port: number): void {
		if (ptr === 0) return;
		if (lenPtr !== 0 && mem.readU32(lenPtr) < 16) return;
		mem.zero(ptr, 16);
		mem.writeU16(ptr, AF_INET);
		mem.writeU16((ptr + 2) >>> 0, swap16(port));
		mem.writeU32((ptr + 4) >>> 0, ip);
		if (lenPtr !== 0) mem.writeU32(lenPtr, 16);
	}

	private completePendingRecvs(sock: GuestSocket): void {
		while (sock.pendingRecvs.length > 0) {
			const p = sock.pendingRecvs[0];
			const total = p.buffers.reduce((n, b) => n + b.len, 0);
			const got = this.takeForRecv(sock, total, false);
			if (!got) return;
			sock.pendingRecvs.shift();
			this.scatter(p.mem, p.buffers, got.data);
			if (p.fromPtr !== 0) this.writeSockaddrIn(p.mem, p.fromPtr, p.fromLenPtr, got.ip, got.port);
			const flags = got.error === WSAEMSGSIZE ? MSG_PARTIAL : 0;
			if (p.flagsPtr !== 0) p.mem.writeU32(p.flagsPtr, flags);
			this.completeOverlapped(p.mem, sock, p.overlapped, p.completionRoutine, got.error === WSAEMSGSIZE ? 0 : got.error, got.data.byteLength, flags);
		}
	}

	// connect to a listening socket in this page: the pair is queued on the listener for accept()
	private connectLoopback(sock: GuestSocket, netIp: number, port: number): number {
		const listener = [...this.sockets.values()].find((s) => s.listening && s.localPort === port && s.type === SOCK_STREAM);
		if (!listener) return WSAECONNREFUSED;
		if (listener.backlog.length >= listener.backlogMax) return WSAECONNREFUSED;
		this.ensureBound(sock);
		const localIp = (netIp & 0xff) === 127 ? netIp : parseIpv4ToNetOrder(VIBE_ADAPTER_IPV4)!;
		const [clientEnd, serverEnd] = createLoopbackPair(formatNetOrderIpv4(localIp), sock.localPort, formatNetOrderIpv4(netIp), port);
		const accepted = this.newSocket(AF_INET, SOCK_STREAM, listener.protocol);
		this.sockets.delete(accepted.handle);
		accepted.bound = true;
		accepted.localIp = localIp;
		accepted.localPort = port;
		accepted.remoteIp = localIp;
		accepted.remotePort = sock.localPort;
		accepted.remoteHost = formatNetOrderIpv4(localIp);
		accepted.connected = true;
		accepted.writeArmed = true;
		accepted.connectedAt = this.nowMs();
		accepted.stream = serverEnd;
		serverEnd.onReadable = () => this.notifySocket(accepted);
		listener.backlog.push(accepted);
		sock.stream?.close();
		sock.stream = clientEnd;
		sock.localIp = localIp;
		clientEnd.onReadable = () => this.notifySocket(sock);
		this.notifySocket(listener);
		return 0;
	}

	private hasListeners(): boolean {
		for (const s of this.sockets.values()) if (s.listening) return true;
		return false;
	}

	private sendLimit(sock: GuestSocket): number {
		return Math.max(WISP_SEND_BUFFER_LIMIT, this.optInt(sock, SOL_SOCKET, SO_SNDBUF, 0));
	}

	// select/WSAPoll readability: data, EOF or an error to report, or a connection to accept
	private isReadable(sock: GuestSocket | undefined): boolean {
		if (!sock) return false;
		if (sock.listening) return sock.backlog.length > 0;
		if (sock.type === SOCK_DGRAM) return this.hasDatagram(sock);
		this.settleConnect(sock);
		if (sock.stream) {
			if (sock.connecting) return false;
			this.pullStream(sock);
			return this.recvHeld(sock) > 0 || sock.shutdownRecv || sock.stream.closed;
		}
		if (!sock.connected) return false;
		// the HTTP bridge answers inside send(), so a blocking socket never waits on it
		return sock.recvOffset < sock.recvBuf.byteLength || !sock.nonBlocking;
	}

	private isWritable(sock: GuestSocket | undefined): boolean {
		if (!sock) return false;
		if (sock.type === SOCK_DGRAM) return true;
		this.settleConnect(sock);
		if (!sock.connected || sock.connecting || sock.shutdownSend) return false;
		return !sock.stream || sock.stream.bufferedAmount < this.sendLimit(sock);
	}

	// select exceptfds: a non-blocking connect that failed
	private hasFailed(sock: GuestSocket | undefined): boolean {
		if (!sock) return false;
		this.settleConnect(sock);
		return !sock.connecting && !sock.connected && sock.pendingError !== 0;
	}

	private writeHostent(mem: GuestMemory, name: string, ip: number): number {
		if (this.hostentBufAddr === 0) {
			// 16B hostent + 8B addrList + 4B aliases + 4B ip + 256B name
			this.hostentBufAddr = mem.heapAlloc(320, true);
		}
		const base = this.hostentBufAddr;
		const addrListPtr = (base + 16) >>> 0;
		const aliasesPtr = (base + 24) >>> 0;
		const ipPtr = (base + 28) >>> 0;
		const hostNamePtr = (base + 32) >>> 0;
		mem.writeCString(hostNamePtr, name, 256);
		mem.writeU32(ipPtr, ip);
		mem.writeU32(addrListPtr, ipPtr);
		mem.writeU32((addrListPtr + 4) >>> 0, 0);
		mem.writeU32(aliasesPtr, 0);
		mem.writeU32(base, hostNamePtr); // h_name
		mem.writeU32((base + 4) >>> 0, aliasesPtr); // h_aliases
		mem.writeU16((base + 8) >>> 0, AF_INET); // h_addrtype
		mem.writeU16((base + 10) >>> 0, 4); // h_length
		mem.writeU32((base + 12) >>> 0, addrListPtr); // h_addr_list
		return base;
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
		this.nextEphemeral = 0;
		this.parkedCalls.clear();
		this.completionQueue.length = 0;
		this.activeTlsHandshakeSocket = null;
		if (this.activeTlsHandshakeTimer) {
			clearTimeout(this.activeTlsHandshakeTimer);
			this.activeTlsHandshakeTimer = null;
		}
		this.tlsHandshakeQueue.length = 0;
	}

	async dispatch(
		dll: string,
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
		onHleThunk?: (thunkAddr: number) => Promise<void> | void,
	): Promise<boolean> {
		const lowerDll = dll.toLowerCase();
		if (lowerDll === 'winhttp.dll') {
			return this.dispatchWinHttp(fn, cpu, mem, readArg, returnStdcall, onHleThunk);
		}
		if (lowerDll === 'wininet.dll') {
			return this.dispatchWinInet(fn, cpu, mem, readArg, returnStdcall);
		}
		if (lowerDll === 'ws2_32.dll' || lowerDll === 'wsock32.dll') {
			return this.dispatchWinsock(fn, cpu, mem, readArg, returnStdcall, onHleThunk);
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
			const res = await this.transport.fetch(rewriteWinNetUrl(url), init);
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
		const hotCracked = hotWininetCrackUrl(urlStr, 0);
		let schemeName: string;
		let portNum: number;
		let hostName: string;
		let userName: string;
		let password: string;
		let urlPath: string;
		let extraInfo: string;
		if (hotCracked && hotCracked.scheme.length > 0 && hotCracked.host.length > 0) {
			schemeName = hotCracked.scheme.toLowerCase();
			portNum = hotCracked.port;
			hostName = hotCracked.host;
			userName = hotCracked.user;
			password = hotCracked.password;
			urlPath = hotCracked.path || '/';
			extraInfo = `${hotCracked.query ? `?${hotCracked.query}` : ''}${hotCracked.fragment ? `#${hotCracked.fragment}` : ''}`;
		} else {
			let parsed: URL;
			try {
				parsed = new URL(urlStr);
			} catch {
				mem.setLastError(ERROR_WINHTTP_INVALID_URL);
				return 0;
			}
			schemeName = parsed.protocol.replace(/:$/, '').toLowerCase();
			portNum = parsed.port
				? Number.parseInt(parsed.port, 10)
				: schemeName === 'https'
					? 443
					: schemeName === 'ftp'
						? 21
						: 80;
			hostName = parsed.hostname;
			userName = decodeURIComponent(parsed.username);
			password = decodeURIComponent(parsed.password);
			urlPath = parsed.pathname || '/';
			extraInfo = `${parsed.search}${parsed.hash}`;
		}

		let schemeId = 0;
		if (schemeName === 'http') {
			schemeId = isWinHttp ? WINHTTP_SCHEME_HTTP : INTERNET_SCHEME_HTTP;
		} else if (schemeName === 'https') {
			schemeId = isWinHttp ? WINHTTP_SCHEME_HTTPS : INTERNET_SCHEME_HTTPS;
		} else if (schemeName === 'ftp') {
			schemeId = isWinHttp ? WINHTTP_SCHEME_FTP : INTERNET_SCHEME_FTP;
		}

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
		onHleThunk?: (thunkAddr: number) => Promise<void> | void,
	): Promise<boolean> {
		// async sessions (WINHTTP_FLAG_ASYNC) report each completion to the status callback; it runs
		// before the API returns, which callers that wait on an event or chain the next call from the
		// callback both accept
		const notify = async (handle: number, status: number, info: number, infoLen: number): Promise<void> => {
			const target = this.handles.get(handle);
			if (!target) return;
			const session = this.handles.get(target.kind === 'session' ? target.handle : target.sessionHandle);
			if (!session || session.kind !== 'session' || (session.flags & WINHTTP_FLAG_ASYNC) === 0) return;
			let cb: NetHandle | undefined = target;
			while (cb && !cb.statusCallback) {
				cb = cb.kind === 'request' ? this.handles.get(cb.connectHandle) : cb.kind === 'connect' ? this.handles.get(cb.sessionHandle) : undefined;
			}
			if (!cb || !cb.statusCallback || ((cb.notifyFlags ?? 0) & status) === 0) return;
			const context = target.options.get(WINHTTP_OPTION_CONTEXT_VALUE) ?? 0;
			await cpu.callGuestStdcallAsync(cb.statusCallback, [handle, context, status, info, infoLen], onHleThunk);
		};
		const notifyDword = async (handle: number, status: number, value: number): Promise<void> => {
			const p = mem.heapAlloc(4, true);
			mem.writeU32(p, value);
			try {
				await notify(handle, status, p, 4);
			} finally {
				mem.heapFree(p);
			}
		};
		const notifyError = async (handle: number, api: number, error: number): Promise<void> => {
			// WINHTTP_ASYNC_RESULT { DWORD_PTR dwResult; DWORD dwError; }
			const p = mem.heapAlloc(8, true);
			mem.writeU32(p, api);
			mem.writeU32((p + 4) >>> 0, error);
			try {
				await notify(handle, WINHTTP_CALLBACK_STATUS_REQUEST_ERROR, p, 8);
			} finally {
				mem.heapFree(p);
			}
		};
		switch (fn) {
			case 'WinHttpSetStatusCallback': {
				const hInternet = readArg(cpu, 0);
				const callback = readArg(cpu, 1);
				const flags = readArg(cpu, 2) >>> 0;
				const handle = this.handles.get(hInternet);
				if (!handle) {
					mem.setLastError(ERROR_INVALID_HANDLE);
					returnStdcall(cpu, 0xffff_ffff, 4); // WINHTTP_INVALID_STATUS_CALLBACK
					return true;
				}
				const previous = handle.statusCallback ?? 0;
				handle.statusCallback = callback;
				handle.notifyFlags = flags;
				mem.setLastError(0);
				returnStdcall(cpu, previous, 4);
				return true;
			}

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
				const sendContext = readArg(cpu, 6) >>> 0;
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
				if (sendContext !== 0) req.options.set(WINHTTP_OPTION_CONTEXT_VALUE, sendContext);

				// Defer network dispatch if caller plans to stream remaining body via WinHttpWriteData
				if (totalLen > optionalLen) {
					await notify(hRequest, WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE, 0, 0);
					mem.setLastError(0);
					returnStdcall(cpu, 1, 7);
					return true;
				}

				const ok = await this.executeRequest(req);
				if (ok) await notify(hRequest, WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE, 0, 0);
				else await notifyError(hRequest, 5, ERROR_WINHTTP_CANNOT_CONNECT); // API_SEND_REQUEST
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
				await notifyDword(hRequest, WINHTTP_CALLBACK_STATUS_WRITE_COMPLETE, bytesToWrite);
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
						await notifyError(hRequest, 1, ERROR_WINHTTP_CANNOT_CONNECT); // API_RECEIVE_RESPONSE
						mem.setLastError(ERROR_WINHTTP_CANNOT_CONNECT);
						returnStdcall(cpu, 0, 2);
						return true;
					}
				}
				await notify(hRequest, WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE, 0, 0);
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
				await notifyDword(hRequest, WINHTTP_CALLBACK_STATUS_DATA_AVAILABLE, remaining);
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
				await notify(hRequest, WINHTTP_CALLBACK_STATUS_READ_COMPLETE, bufPtr, toCopy);
				mem.setLastError(0);
				returnStdcall(cpu, 1, 4);
				return true;
			}

			case 'WinHttpCloseHandle': {
				const hInternet = readArg(cpu, 0);
				if (this.handles.has(hInternet)) await notifyDword(hInternet, WINHTTP_CALLBACK_STATUS_HANDLE_CLOSING, hInternet);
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
		if (trimmed.length === 0 || trimmed.toLowerCase() === 'localhost') {
			return parseIpv4ToNetOrder('127.0.0.1')!;
		}
		// Check unified HostsTable (vibeos > holywisp > os) before synthetic 10.200.x.y fallback.
		const hostsIp = sharedHostsTable.resolve(trimmed, 'ipv4');
		if (hostsIp) {
			const parsedHostsIp = parseIpv4ToNetOrder(hostsIp);
			if (parsedHostsIp !== null) return parsedHostsIp;
		}
		// the machine's own name is its adapter address, which programs look up to find their LAN IP
		if (trimmed.toLowerCase() === this.hostname) return parseIpv4ToNetOrder(VIBE_ADAPTER_IPV4)!;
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
		const known = WELL_KNOWN_SERVICES.find((e) => e[0] === trimmed);
		if (known) return known[1];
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
			const res = await this.transport.fetch(rewriteWinNetUrl(url), {
				method,
				headers,
				body: body.byteLength > 0 ? body : undefined,
			});
			const resLines: string[] = [`HTTP/1.1 ${res.status} ${res.statusText || defaultStatusText(res.status)}`];
			for (const [k, v] of Object.entries(res.headers)) {
				const lower = k.toLowerCase();
				if (lower === 'content-length' || lower === 'transfer-encoding' || lower === 'content-encoding') {
					continue;
				}
				resLines.push(`${k}: ${v}`);
			}
			resLines.push(`Content-Length: ${res.body.byteLength}`);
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
		onHleThunk?: (thunkAddr: number) => void,
	): Promise<boolean> {
		this.lastIsX64 = (cpu as unknown as { isX64?: boolean }).isX64 === true;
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

			case 'socket':
			case 'WSASocketA':
			case 'WSASocketW': {
				const isWsa = resolvedFn !== 'socket';
				const argc = isWsa ? 6 : 3;
				let af = readArg(cpu, 0) | 0;
				let type = readArg(cpu, 1) | 0;
				let protocol = readArg(cpu, 2) | 0;
				if (isWsa) {
					// FROM_PROTOCOL_INFO (-1) takes the field from the WSAPROTOCOL_INFO
					const info = readArg(cpu, 3);
					if (info !== 0) {
						if (af === -1) af = mem.readU32((info + 76) >>> 0) | 0;
						if (type === -1) type = mem.readU32((info + 88) >>> 0) | 0;
						if (protocol === -1) protocol = mem.readU32((info + 92) >>> 0) | 0;
					}
				}
				const fail = (err: number): boolean => {
					this.wsaLastError = err;
					returnStdcall(cpu, INVALID_SOCKET, argc);
					return true;
				};
				// AF_UNSPEC picks the family from the protocol, and the only one here is IPv4
				if (af === 0) af = AF_INET;
				if (af !== AF_INET) return fail(WSAEAFNOSUPPORT);
				if (type === SOCK_RAW) return fail(WSAEACCES);
				if (type !== SOCK_STREAM && type !== SOCK_DGRAM) return fail(WSAESOCKTNOSUPPORT);
				if (protocol !== 0 && protocol !== (type === SOCK_STREAM ? IPPROTO_TCP : IPPROTO_UDP)) return fail(WSAEPROTONOSUPPORT);
				const sock = this.newSocket(af, type, protocol || (type === SOCK_STREAM ? IPPROTO_TCP : IPPROTO_UDP));
				// WSA_FLAG_OVERLAPPED; socket() sockets are overlapped capable as well
				sock.overlapped = !isWsa || (readArg(cpu, 5) & 0x01) !== 0;
				if (type === SOCK_DGRAM) sock.writeArmed = true;
				this.wsaLastError = 0;
				returnStdcall(cpu, sock.handle, argc);
				return true;
			}

			case 'bind': {
				const sock = this.sockets.get(readArg(cpu, 0));
				const namePtr = readArg(cpu, 1);
				const namelen = readArg(cpu, 2) | 0;
				const fail = (err: number): boolean => {
					this.wsaLastError = err;
					returnStdcall(cpu, SOCKET_ERROR, 3);
					return true;
				};
				if (!sock) return fail(WSAENOTSOCK);
				if (namePtr === 0 || namelen < 16) return fail(WSAEFAULT);
				const family = mem.readU16(namePtr);
				if (family !== sock.af || (family !== AF_INET && family !== AF_INET6)) return fail(WSAEAFNOSUPPORT);
				if (family === AF_INET6 && namelen < 28) return fail(WSAEFAULT);
				if (sock.bound) return fail(WSAEINVAL);
				let port = swap16(mem.readU16((namePtr + 2) >>> 0));
				let ip = 0;
				let bindAddrStr = '0.0.0.0';
				let multicast = false;
				if (family === AF_INET) {
					ip = mem.readU32((namePtr + 4) >>> 0);
					const firstOctet = ip & 0xff;
					multicast = firstOctet >= 224 && firstOctet <= 239;
					if (!this.isLocalIp(ip) && !(multicast && sock.type === SOCK_DGRAM)) return fail(WSAEADDRNOTAVAIL);
					bindAddrStr = formatNetOrderIpv4(ip);
				} else {
					let allZero = true;
					let isV6Loopback = true;
					for (let i = 0; i < 16; i++) {
						const b = mem.readU8((namePtr + 8 + i) >>> 0);
						if (b !== 0) allZero = false;
						if (i < 15 ? b !== 0 : b !== 1) isV6Loopback = false;
					}
					if (!allZero && !isV6Loopback) return fail(WSAEADDRNOTAVAIL);
					bindAddrStr = isV6Loopback ? '::1' : '::';
					ip = isV6Loopback ? parseIpv4ToNetOrder('127.0.0.1')! : 0;
				}
				const reuse = this.optInt(sock, SOL_SOCKET, SO_REUSEADDR) !== 0;
				const exclusiveSock = this.optInt(sock, SOL_SOCKET, SO_EXCLUSIVEADDRUSE) !== 0;
				if (port === 0) {
					port = this.ephemeralPort();
				} else {
					const holder = this.portInUse(port, sock.type, sock);
					const exclusive = holder !== null && this.optInt(holder, SOL_SOCKET, SO_EXCLUSIVEADDRUSE) !== 0;
					if (holder && (!reuse || exclusive || exclusiveSock)) return fail(WSAEADDRINUSE);
				}
				if (!multicast) {
					try {
						sock.loopbackBinding = sharedLoopbackRouter.bind({
							proto: sock.type === SOCK_DGRAM ? 'udp' : 'tcp',
							address: bindAddrStr,
							port,
							reuseAddr: reuse,
							exclusiveAddrUse: exclusiveSock,
							ownerId: `win32-sock-${sock.handle}`,
						});
						port = sock.loopbackBinding.port;
					} catch {
						return fail(WSAEADDRINUSE);
					}
				}
				sock.bound = true;
				sock.localPort = port;
				sock.localIp = multicast ? 0 : ip;
				if (family === AF_INET6) sock.localIp6 = bindAddrStr;
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'listen': {
				const sock = this.sockets.get(readArg(cpu, 0));
				const backlog = readArg(cpu, 1) | 0;
				const fail = (err: number): boolean => {
					this.wsaLastError = err;
					returnStdcall(cpu, SOCKET_ERROR, 2);
					return true;
				};
				if (!sock) return fail(WSAENOTSOCK);
				if (sock.type !== SOCK_STREAM) return fail(WSAEOPNOTSUPP);
				if (sock.connected || sock.connecting) return fail(WSAEISCONN);
				if (!sock.bound) return fail(WSAEINVAL);
				sock.listening = true;
				// SOMAXCONN (0x7fffffff) is "the provider's maximum", 200 on server SKUs
				sock.backlogMax = backlog <= 0 ? 1 : Math.min(backlog, 200);
				if (sock.loopbackBinding) {
					sock.loopbackBinding.listen((conn) => {
						if (!sock.listening || sock.backlog.length >= sock.backlogMax) {
							conn.close();
							return;
						}
						const accepted = this.newSocket(sock.af, SOCK_STREAM, sock.protocol);
						this.sockets.delete(accepted.handle);
						const peerIp = parseIpv4ToNetOrder(conn.remoteAddress) ?? parseIpv4ToNetOrder('127.0.0.1')!;
						accepted.bound = true;
						accepted.localIp = sock.localIp || parseIpv4ToNetOrder('127.0.0.1')!;
						accepted.localPort = sock.localPort;
						accepted.remoteIp = peerIp;
						accepted.remotePort = conn.remotePort;
						accepted.remoteHost = conn.remoteAddress;
						accepted.connected = true;
						accepted.writeArmed = true;
						accepted.connectedAt = this.nowMs();
						const wrapped = wrapLoopbackConnectionAsWinNetStream(conn, 'tcp');
						accepted.stream = wrapped;
						wrapped.onReadable = () => this.notifySocket(accepted);
						sock.backlog.push(accepted);
						this.notifySocket(sock);
					}, sock.backlogMax);
				}
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 2);
				return true;
			}

			case 'accept':
			case 'WSAAccept': {
				const argc = resolvedFn === 'accept' ? 3 : 5;
				const s = readArg(cpu, 0);
				const sock = this.sockets.get(s);
				const addrPtr = readArg(cpu, 1);
				const addrLenPtr = readArg(cpu, 2);
				const fail = (err: number): boolean => {
					this.unpark(resolvedFn);
					this.wsaLastError = err;
					returnStdcall(cpu, INVALID_SOCKET, argc);
					return true;
				};
				if (!sock) return fail(WSAENOTSOCK);
				if (!sock.listening) return fail(WSAEINVAL);
				if (addrPtr !== 0 && (addrLenPtr === 0 || mem.readU32(addrLenPtr) < 16)) return fail(WSAEFAULT);
				while (sock.backlog.length === 0) {
					if (sock.nonBlocking) {
						this.reenableAsync(sock, FD_ACCEPT);
						return fail(WSAEWOULDBLOCK);
					}
					if (await this.blockOn(resolvedFn, [sock], -1)) return true;
					if (!this.sockets.has(s)) return fail(10004); // WSAEINTR: closed under the wait
				}
				this.unpark(resolvedFn);
				const child = sock.backlog.shift()!;
				// the accepted socket takes the listener's mode, events and messages
				child.nonBlocking = sock.nonBlocking;
				child.eventHandle = sock.eventHandle;
				child.eventMask = sock.eventMask;
				child.asyncHwnd = sock.asyncHwnd;
				child.asyncMsg = sock.asyncMsg;
				child.asyncMask = sock.asyncMask;
				child.options = new Map(sock.options);
				this.sockets.set(child.handle, child);
				this.writeSockaddrIn(mem, addrPtr, addrLenPtr, child.remoteIp, child.remotePort);
				this.reenableAsync(sock, FD_ACCEPT);
				this.notifySocket(child);
				this.wsaLastError = 0;
				returnStdcall(cpu, child.handle, argc);
				return true;
			}

			case 'connect':
			case 'WSAConnect': {
				const argc = resolvedFn === 'connect' ? 3 : 7;
				const s = readArg(cpu, 0);
				const namePtr = readArg(cpu, 1);
				const namelen = readArg(cpu, 2) | 0;
				const sock = this.sockets.get(s);
				const fail = (err: number): boolean => {
					this.unpark(resolvedFn);
					this.wsaLastError = err;
					returnStdcall(cpu, SOCKET_ERROR, argc);
					return true;
				};
				const ok = (): boolean => {
					this.unpark(resolvedFn);
					this.wsaLastError = 0;
					returnStdcall(cpu, 0, argc);
					return true;
				};
				if (!sock) return fail(WSAENOTSOCK);

				// a parked blocking connect running again: only the outcome is left to learn
				if (sock.connecting && !sock.nonBlocking && this.parkedCalls.size > 0) {
					this.settleConnect(sock);
					if (sock.connecting) {
						if (await this.blockOn(resolvedFn, [sock], -1)) return true;
						this.settleConnect(sock);
					}
					if (!sock.connecting) return sock.connected ? ok() : fail(sock.pendingError || WSAECONNREFUSED);
				}

				if (namePtr === 0 || namelen < 16) return fail(WSAEFAULT);
				const connectFamily = mem.readU16(namePtr);
				if (connectFamily !== sock.af || (connectFamily !== AF_INET && connectFamily !== AF_INET6)) return fail(WSAEAFNOSUPPORT);
				if (connectFamily === AF_INET6 && namelen < 28) return fail(WSAEFAULT);
				if (sock.listening) return fail(WSAEINVAL);
				const netPort = mem.readU16((namePtr + 2) >>> 0);
				let netIp = 0;
				let connectAddrStr = '';
				if (connectFamily === AF_INET) {
					netIp = mem.readU32((namePtr + 4) >>> 0);
					connectAddrStr = formatNetOrderIpv4(netIp);
				} else {
					let isV6Loopback = true;
					for (let i = 0; i < 16; i++) {
						const b = mem.readU8((namePtr + 8 + i) >>> 0);
						if (i < 15 ? b !== 0 : b !== 1) isV6Loopback = false;
					}
					if (!isV6Loopback) return fail(WSAEADDRNOTAVAIL);
					netIp = parseIpv4ToNetOrder('127.0.0.1')!;
					connectAddrStr = '::1';
				}
				const port = swap16(netPort);
				if (sock.type === SOCK_STREAM) {
					if (sock.connecting) return fail(WSAEALREADY);
					if (sock.connected) return fail(WSAEISCONN);
					if (netIp === 0 || port === 0) return fail(WSAEADDRNOTAVAIL);
				}
				if (netIp === 0xffff_ffff && sock.type === SOCK_DGRAM && this.optInt(sock, SOL_SOCKET, SO_BROADCAST) === 0) {
					return fail(WSAEACCES);
				}
				sock.remotePort = port;
				sock.remoteIp = netIp;
				sock.remoteHost = connectFamily === AF_INET6 ? '::1' : (this.ipToHost.get(netIp) ?? connectAddrStr);
				sock.pendingError = 0;
				this.ensureBound(sock);
				if (sock.localIp === 0) sock.localIp = parseIpv4ToNetOrder(VIBE_ADAPTER_IPV4)!;

				if (sock.type === SOCK_DGRAM) {
					sock.connected = true;
					return ok();
				}

				const opener = this.streamOpener();
				if (connectFamily === AF_INET6 || this.isLocalIp(netIp)) {
					const routed = sharedLoopbackRouter.connect({
						address: connectAddrStr,
						port,
						clientPort: sock.localPort,
					});
					if (routed) {
						sock.stream?.close();
						const wrapped = wrapLoopbackConnectionAsWinNetStream(routed, 'tcp');
						sock.stream = wrapped;
						wrapped.onReadable = () => this.notifySocket(sock);
						sock.pendingError = 0;
					} else {
						const err = this.connectLoopback(sock, netIp, port);
						if (err !== 0 && opener === null && !this.hasListeners() && FETCH_BRIDGE_HTTP_PORTS.has(port)) {
							// node runs with no relay keep the fetch based HTTP bridge for plaintext HTTP ports
							sock.connected = true;
							return ok();
						}
						sock.pendingError = err;
					}
				} else if (opener) {
					// the relay resolves the name; the synthetic address only carried it here
					this.startOrQueueTlsConnect(sock, opener, rewriteWinNetStreamHost(sock.remoteHost, sock.remotePort), sock.remotePort);
				} else if (!FETCH_BRIDGE_HTTP_PORTS.has(port)) {
					// Without a raw stream opener, tryBridgeHttpSocket() can only parse plaintext HTTP/1.x;
					// failing connect() here prevents TLS clients (libcurl on 443) from spinning in select()==0.
					sock.pendingError = WSAENETDOWN;
				}
				sock.connecting = true;
				this.settleConnect(sock);
				if (sock.nonBlocking) {
					// Windows reports even an instant connect as in progress; select, FD_CONNECT
					// and SO_ERROR carry the outcome
					this.notifySocket(sock);
					return fail(WSAEWOULDBLOCK);
				}
				while (sock.connecting) {
					if (await this.blockOn(resolvedFn, [sock], -1)) return true;
					this.settleConnect(sock);
				}
				if (!sock.connected) {
					const err = sock.pendingError || WSAECONNREFUSED;
					sock.connectEventPending = false;
					return fail(err);
				}
				sock.connectEventPending = false;
				this.notifySocket(sock);
				return ok();
			}

			case 'send':
			case 'sendto':
			case 'WSASend':
			case 'WSASendTo': {
				const isWsa = resolvedFn.startsWith('WSA');
				const isTo = resolvedFn === 'sendto' || resolvedFn === 'WSASendTo';
				const argc = resolvedFn === 'send' ? 4 : resolvedFn === 'sendto' ? 6 : resolvedFn === 'WSASend' ? 7 : 9;
				const s = readArg(cpu, 0);
				const sock = this.sockets.get(s);
				let data: Uint8Array;
				let toPtr = 0;
				let toLen = 0;
				let sentPtr = 0;
				let overlapped = 0;
				let routine = 0;
				if (isWsa) {
					const bufs = this.readWsaBufs(mem, readArg(cpu, 1), readArg(cpu, 2) >>> 0);
					data = this.gather(mem, bufs);
					sentPtr = readArg(cpu, 3);
					if (isTo) {
						toPtr = readArg(cpu, 5);
						toLen = readArg(cpu, 6) | 0;
						overlapped = readArg(cpu, 7);
						routine = readArg(cpu, 8);
					} else {
						overlapped = readArg(cpu, 5);
						routine = readArg(cpu, 6);
					}
				} else {
					const bufPtr = readArg(cpu, 1);
					const len = readArg(cpu, 2) | 0;
					data = len > 0 && bufPtr !== 0 ? mem.readBytes(bufPtr, len) : new Uint8Array(0);
					if (isTo) {
						toPtr = readArg(cpu, 4);
						toLen = readArg(cpu, 5) | 0;
					}
				}
				const fail = (err: number): boolean => {
					this.unpark(resolvedFn);
					this.wsaLastError = err;
					returnStdcall(cpu, SOCKET_ERROR, argc);
					return true;
				};
				const done = (n: number): boolean => {
					this.unpark(resolvedFn);
					this.wsaLastError = 0;
					if (isWsa) {
						if (sentPtr !== 0) mem.writeU32(sentPtr, n);
						if (overlapped !== 0 && sock) this.completeOverlapped(mem, sock, overlapped, routine, 0, n, 0);
						returnStdcall(cpu, 0, argc);
					} else {
						returnStdcall(cpu, n, argc);
					}
					return true;
				};
				if (!sock) return fail(WSAENOTSOCK);
				if (sock.shutdownSend) return fail(WSAESHUTDOWN);

				if (sock.type === SOCK_DGRAM) {
					let ip = sock.remoteIp;
					let port = sock.remotePort;
					let host = sock.remoteHost;
					if (toPtr !== 0) {
						if (toLen < 16) return fail(WSAEFAULT);
						if (mem.readU16(toPtr) !== AF_INET) return fail(WSAEAFNOSUPPORT);
						ip = mem.readU32((toPtr + 4) >>> 0);
						port = swap16(mem.readU16((toPtr + 2) >>> 0));
						host = this.ipToHost.get(ip) ?? formatNetOrderIpv4(ip);
					}
					if (!host || port === 0) return fail(sock.connected ? WSAEADDRNOTAVAIL : 10039); // WSAEDESTADDRREQ
					if (data.byteLength > MAX_UDP_PAYLOAD) return fail(WSAEMSGSIZE);
					this.ensureBound(sock);
					const firstOctet = ip & 0xff;
					const broadcast = ip === 0xffff_ffff || ip === parseIpv4ToNetOrder('10.0.2.255');
					const multicast = firstOctet >= 224 && firstOctet <= 239;
					if (broadcast && this.optInt(sock, SOL_SOCKET, SO_BROADCAST) === 0) return fail(WSAEACCES);
					if (broadcast || multicast || this.isLocalIp(ip)) {
						// no LAN behind the relay: broadcast and multicast reach only sockets in this page
						const srcIp = this.isLocalIp(ip) && (ip & 0xff) === 127 ? ip : parseIpv4ToNetOrder(VIBE_ADAPTER_IPV4)!;
						for (const peer of this.sockets.values()) {
							if (peer === sock && !multicast) continue;
							if (peer.type !== SOCK_DGRAM || !peer.bound || peer.localPort !== port) continue;
							if (multicast && !peer.options.has(`${IPPROTO_IP}:${IP_ADD_MEMBERSHIP}`)) continue;
							peer.udpInbox.push({ data: data.slice(), ip: srcIp, port: sock.localPort });
							this.notifySocket(peer);
						}
						return done(data.byteLength);
					}
					const opener = this.streamOpener();
					if (!opener) return fail(WSAENETDOWN);
					this.udpStreamFor(sock, opener, host, port).send(data);
					return done(data.byteLength);
				}

				// stream sockets ignore a sendto address, as on Windows
				this.settleConnect(sock);
				if (!sock.connected) return fail(WSAENOTCONN);
				if (data.byteLength === 0) return done(0);
				const stream = sock.stream;
				if (stream) {
					const err = this.streamErrorFor(sock);
					if (stream.closed) return fail(err || WSAECONNRESET);
					const limit = Math.max(WISP_SEND_BUFFER_LIMIT, this.optInt(sock, SOL_SOCKET, SO_SNDBUF, 0));
					if (overlapped === 0 && stream.bufferedAmount >= limit) {
						if (sock.nonBlocking) {
							sock.writeArmed = false;
							sock.asyncPosted &= ~FD_WRITE;
							this.wantWrite.add(sock);
							return fail(WSAEWOULDBLOCK);
						}
						const timeout = this.optInt(sock, SOL_SOCKET, SO_SNDTIMEO) || getDefaultSocketTimeoutMs();
						while (stream.bufferedAmount >= limit && !stream.closed) {
							if (this.parkedTimedOut(resolvedFn)) return fail(WSAETIMEDOUT);
							if (await this.blockOn(resolvedFn, [sock], timeout)) return true;
							if (timeout > 0 && stream.bufferedAmount >= limit) return fail(WSAETIMEDOUT);
						}
						if (stream.closed) return fail(this.streamErrorFor(sock) || WSAECONNRESET);
					}
					// a non-blocking send takes what fits under the buffer limit, like a full TCP window
					let n = data.byteLength;
					if (sock.nonBlocking && overlapped === 0 && !isWsa) n = Math.min(n, Math.max(1, limit - stream.bufferedAmount));
					sock.sentAny = true;
					sock.connectWakePending = false;
					const sentChunk = n === data.byteLength ? data : data.subarray(0, n);
					stream.send(sentChunk);
					// Release the TLS handshake pacing slot once the client sends ChangeCipherSpec
					// (0x14), Alert (0x15), or Application Data (0x17) after server handshake bytes,
					// or any non-TLS payload.
					if (this.activeTlsHandshakeSocket === sock && sentChunk.byteLength > 0) {
						const recType = sentChunk[0];
						if (recType !== 0x16 && (sock.receivedAny || (recType !== 0x14 && recType !== 0x15 && recType !== 0x17))) {
							this.releaseTlsHandshakeSlot(sock);
						}
					}
					return done(n);
				}
				if (sock.sendBuf.byteLength === 0 && data.byteLength >= 2 && data[0] === 0x16 && data[1] === 0x03) {
					// Raw TLS ClientHello on a fetch-only bridge socket can never complete.
					return fail(WSAENETDOWN);
				}
				sock.sendBuf = concatUint8Arrays([sock.sendBuf, data]);
				await this.tryBridgeHttpSocket(sock);
				return done(data.byteLength);
			}

			case 'recv':
			case 'recvfrom':
			case 'WSARecv':
			case 'WSARecvFrom':
			case 'WSARecvEx': {
				const isWsa = resolvedFn === 'WSARecv' || resolvedFn === 'WSARecvFrom';
				const isFrom = resolvedFn === 'recvfrom' || resolvedFn === 'WSARecvFrom';
				const argc = resolvedFn === 'recv' || resolvedFn === 'WSARecvEx' ? 4 : resolvedFn === 'recvfrom' ? 6 : resolvedFn === 'WSARecv' ? 7 : 9;
				const s = readArg(cpu, 0);
				const sock = this.sockets.get(s);
				let bufs: Array<{ ptr: number; len: number }>;
				let flags = 0;
				let flagsPtr = 0;
				let recvdPtr = 0;
				let fromPtr = 0;
				let fromLenPtr = 0;
				let overlapped = 0;
				let routine = 0;
				if (isWsa) {
					bufs = this.readWsaBufs(mem, readArg(cpu, 1), readArg(cpu, 2) >>> 0);
					recvdPtr = readArg(cpu, 3);
					flagsPtr = readArg(cpu, 4);
					flags = flagsPtr !== 0 ? mem.readU32(flagsPtr) : 0;
					if (isFrom) {
						fromPtr = readArg(cpu, 5);
						fromLenPtr = readArg(cpu, 6);
						overlapped = readArg(cpu, 7);
						routine = readArg(cpu, 8);
					} else {
						overlapped = readArg(cpu, 5);
						routine = readArg(cpu, 6);
					}
				} else {
					bufs = [{ ptr: readArg(cpu, 1), len: Math.max(0, readArg(cpu, 2) | 0) }];
					if (resolvedFn === 'WSARecvEx') {
						flagsPtr = readArg(cpu, 3);
						flags = flagsPtr !== 0 ? mem.readU32(flagsPtr) : 0;
					} else {
						flags = readArg(cpu, 3);
					}
					if (isFrom) {
						fromPtr = readArg(cpu, 4);
						fromLenPtr = readArg(cpu, 5);
					}
				}
				const total = bufs.reduce((n, b) => n + b.len, 0);
				const peek = (flags & MSG_PEEK) !== 0;
				const fail = (err: number): boolean => {
					this.unpark(resolvedFn);
					this.wsaLastError = err;
					returnStdcall(cpu, SOCKET_ERROR, argc);
					return true;
				};
				if (!sock) return fail(WSAENOTSOCK);
				if (sock.localShutRecv) return fail(WSAESHUTDOWN);
				if ((flags & MSG_OOB) !== 0) return fail(WSAEINVAL); // no urgent data ever arrives
				if (fromPtr !== 0 && fromLenPtr !== 0 && mem.readU32(fromLenPtr) < 16 && sock.type === SOCK_DGRAM) return fail(WSAEFAULT);
				if (sock.type === SOCK_STREAM) {
					if (sock.listening) return fail(WSAENOTCONN);
					this.settleConnect(sock);
					if (sock.connecting || (!sock.connected && !sock.stream)) return fail(WSAENOTCONN);
				}
				const finish = (got: { data: Uint8Array; ip: number; port: number; error: number }): boolean => {
					this.unpark(resolvedFn);
					this.scatter(mem, bufs, got.data);
					if (sock.type === SOCK_DGRAM && fromPtr !== 0) this.writeSockaddrIn(mem, fromPtr, fromLenPtr, got.ip, got.port);
					if (!peek) this.reenableAsync(sock, FD_READ);
					if (got.data.byteLength > 0 && !peek) this.signalSocketEvent(sock);
					if (got.error !== 0 && got.error !== WSAEMSGSIZE) return fail(got.error);
					const outFlags = got.error === WSAEMSGSIZE ? MSG_PARTIAL : 0;
					if (isWsa) {
						if (recvdPtr !== 0) mem.writeU32(recvdPtr, got.data.byteLength);
						if (flagsPtr !== 0) mem.writeU32(flagsPtr, outFlags);
						if (got.error === WSAEMSGSIZE) return fail(WSAEMSGSIZE);
						if (overlapped !== 0) this.completeOverlapped(mem, sock, overlapped, routine, 0, got.data.byteLength, outFlags);
						this.wsaLastError = 0;
						returnStdcall(cpu, 0, argc);
						return true;
					}
					if (resolvedFn === 'WSARecvEx') {
						// WSARecvEx reports a cut datagram through MSG_PARTIAL instead of failing
						if (flagsPtr !== 0) mem.writeU32(flagsPtr, outFlags);
						this.wsaLastError = 0;
						returnStdcall(cpu, got.data.byteLength, argc);
						return true;
					}
					if (got.error === WSAEMSGSIZE) return fail(WSAEMSGSIZE);
					this.wsaLastError = 0;
					returnStdcall(cpu, got.data.byteLength, argc);
					return true;
				};

				let got = this.takeForRecv(sock, total, peek);
				if (got) return finish(got);

				// the fetch based HTTP bridge answers synchronously, so nothing queued means EOF
				if (sock.type === SOCK_STREAM && !sock.stream) {
					if (sock.nonBlocking && sock.recvBuf.byteLength === 0) return fail(WSAEWOULDBLOCK);
					return finish({ data: new Uint8Array(0), ip: 0, port: 0, error: 0 });
				}

				if (overlapped !== 0) {
					sock.pendingRecvs.push({ buffers: bufs, overlapped, completionRoutine: routine, flagsPtr, fromPtr, fromLenPtr, mem });
					// STATUS_PENDING until completePendingRecvs fills it
					if (this.lastIsX64) {
						mem.writeU64(overlapped, 0x0000_0103n);
						mem.writeU64((overlapped + 8) >>> 0, 0n);
					} else {
						mem.writeU32(overlapped, 0x0000_0103);
						mem.writeU32((overlapped + 4) >>> 0, 0);
					}
					this.wsaLastError = WSA_IO_PENDING;
					returnStdcall(cpu, SOCKET_ERROR, argc);
					return true;
				}
				if (sock.nonBlocking) {
					this.reenableAsync(sock, FD_READ);
					return fail(WSAEWOULDBLOCK);
				}
				const timeout = this.optInt(sock, SOL_SOCKET, SO_RCVTIMEO) || getDefaultSocketTimeoutMs();
				for (;;) {
					if (this.parkedTimedOut(resolvedFn)) return fail(WSAETIMEDOUT);
					if (await this.blockOn(resolvedFn, [sock], timeout)) return true;
					if (!this.sockets.has(s)) return fail(10004); // WSAEINTR: closed under the wait
					got = this.takeForRecv(sock, total, peek);
					if (got) return finish(got);
					if (timeout > 0) return fail(WSAETIMEDOUT);
				}
			}

			case 'closesocket': {
				const s = readArg(cpu, 0);
				const closing = this.sockets.get(s);
				if (!closing) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, SOCKET_ERROR, 1);
					return true;
				}
				this.sockets.delete(s);
				this.releaseTlsHandshakeSlot(closing);
				closing.loopbackBinding?.unbind();
				closing.loopbackBinding = undefined;
				closing.stream?.close();
				if (closing.udpStreams) for (const u of closing.udpStreams.values()) u.close();
				for (const child of closing.backlog) child.stream?.close();
				closing.backlog.length = 0;
				// outstanding overlapped receives end with WSA_OPERATION_ABORTED
				for (const p of closing.pendingRecvs.splice(0)) {
					this.overlappedErrors.set(p.overlapped, 995);
					this.completeOverlapped(p.mem, closing, p.overlapped, p.completionRoutine, 995, 0, 0);
				}
				this.wantWrite.delete(closing);
				const w = closing.waiters.splice(0);
				for (const fn of w) fn();
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 1);
				return true;
			}

			case 'setsockopt': {
				const s = readArg(cpu, 0);
				const level = readArg(cpu, 1) >>> 0;
				const optname = readArg(cpu, 2) >>> 0;
				const optval = readArg(cpu, 3);
				const optlen = readArg(cpu, 4) | 0;
				const sock = this.sockets.get(s);
				const fail = (err: number): boolean => {
					this.wsaLastError = err;
					returnStdcall(cpu, SOCKET_ERROR, 5);
					return true;
				};
				if (!sock) return fail(WSAENOTSOCK);
				if (optval === 0 && optlen > 0) return fail(WSAEFAULT);
				if (level === SOL_SOCKET && optname === SO_LINGER && optlen < 4) return fail(WSAEFAULT);
				if (optlen < 0) return fail(WSAEFAULT);
				const value = optval !== 0 && optlen > 0 ? mem.readBytes(optval, optlen) : new Uint8Array(0);
				if (level === SOL_SOCKET && optname === SO_DONTLINGER) {
					// SO_DONTLINGER is the inverse of SO_LINGER's l_onoff
					const on = value.length > 0 && value.some((b) => b !== 0);
					sock.options.set(`${SOL_SOCKET}:${SO_LINGER}`, new Uint8Array([on ? 0 : 1, 0, 0, 0]));
				} else if (level === IPPROTO_IP && optname === IP_MULTICAST_IF) {
					sock.options.set(`${level}:${optname}`, value);
				} else {
					sock.options.set(`${level}:${optname}`, value);
				}
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 5);
				return true;
			}

			case 'getsockopt': {
				const s = readArg(cpu, 0);
				const level = readArg(cpu, 1) >>> 0;
				const optname = readArg(cpu, 2) >>> 0;
				const optval = readArg(cpu, 3);
				const optlenPtr = readArg(cpu, 4);
				const sock = this.sockets.get(s);
				const fail = (err: number): boolean => {
					this.wsaLastError = err;
					returnStdcall(cpu, SOCKET_ERROR, 5);
					return true;
				};
				if (!sock) return fail(WSAENOTSOCK);
				if (optval === 0 || optlenPtr === 0) return fail(WSAEFAULT);
				const maxLen = mem.readU32(optlenPtr) | 0;
				if (maxLen <= 0) return fail(WSAEFAULT);
				let out: Uint8Array | null = null;
				const int = (v: number): Uint8Array => {
					const b = new Uint8Array(4);
					new DataView(b.buffer).setUint32(0, v >>> 0, true);
					return b;
				};
				if (level === SOL_SOCKET) {
					switch (optname) {
						case SO_TYPE:
							out = int(sock.type);
							break;
						case SO_ERROR:
							this.settleConnect(sock);
							out = int(sock.pendingError);
							sock.pendingError = 0;
							break;
						case SO_ACCEPTCONN:
							out = int(sock.listening ? 1 : 0);
							break;
						case SO_SNDBUF:
						case SO_RCVBUF:
							out = sock.options.get(`${level}:${optname}`) ?? int(DEFAULT_SOCKET_BUFFER);
							break;
						case SO_LINGER:
							if (maxLen < 4) return fail(WSAEFAULT);
							out = sock.options.get(`${level}:${optname}`) ?? int(0);
							break;
						case SO_DONTLINGER: {
							const l = sock.options.get(`${SOL_SOCKET}:${SO_LINGER}`);
							out = int(l && l[0] !== 0 ? 0 : 1);
							break;
						}
						case SO_CONNECT_TIME:
							// seconds connected, 0xffffffff while not connected (ConnectEx users poll this)
							out = int(sock.connected ? Math.floor((this.nowMs() - sock.connectedAt) / 1000) : 0xffff_ffff);
							break;
						default:
							out = sock.options.get(`${level}:${optname}`) ?? int(0);
					}
				} else {
					out = sock.options.get(`${level}:${optname}`) ?? int(0);
				}
				// BOOL options set through a char come back the same size; a short buffer gets the low bytes
				const copyLen = Math.min(maxLen, out.byteLength);
				mem.writeBytes(optval, out.subarray(0, copyLen));
				mem.writeU32(optlenPtr, copyLen);
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 5);
				return true;
			}

			case 'ioctlsocket': {
				const s = readArg(cpu, 0);
				const cmd = readArg(cpu, 1) >>> 0;
				const argp = readArg(cpu, 2);
				const sock = this.sockets.get(s);
				const fail = (err: number): boolean => {
					this.wsaLastError = err;
					returnStdcall(cpu, SOCKET_ERROR, 3);
					return true;
				};
				if (!sock) return fail(WSAENOTSOCK);
				if (argp === 0) return fail(WSAEFAULT);
				if (cmd === FIONBIO) {
					const nb = mem.readU32(argp) !== 0;
					// a socket under WSAEventSelect or WSAAsyncSelect cannot go back to blocking
					if (!nb && ((sock.eventHandle !== 0 && sock.eventMask !== 0) || (sock.asyncHwnd !== 0 && sock.asyncMask !== 0))) {
						return fail(WSAEINVAL);
					}
					sock.nonBlocking = nb;
				} else if (cmd === FIONREAD) {
					this.pullStream(sock);
					let avail = this.recvHeld(sock);
					if (sock.type === SOCK_DGRAM) {
						for (const d of sock.udpInbox) avail += d.data.byteLength;
						for (const u of sock.udpStreams?.values() ?? []) {
							const head = u.available > 0 ? u.read(0x7fff_ffff, true) : null;
							if (head) avail += head.byteLength;
						}
					}
					mem.writeU32(argp, avail);
				} else if (cmd === SIOCATMARK) {
					// no urgent data is ever pending
					mem.writeU32(argp, 1);
				} else {
					return fail(WSAEINVAL);
				}
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'select': {
				const isX64 = (cpu as unknown as { isX64?: boolean }).isX64 === true;
				const fdOffset = isX64 ? 8 : 4;
				const fdStride = isX64 ? 8 : 4;
				const readfds = readArg(cpu, 1);
				const writefds = readArg(cpu, 2);
				const exceptfds = readArg(cpu, 3);
				const timeoutPtr = readArg(cpu, 4);
				const readSet = (ptr: number): number[] => {
					if (ptr === 0) return [];
					const count = Math.min(MAX_FD_SET, mem.readU32(ptr));
					const fds: number[] = [];
					for (let i = 0; i < count; i++) {
						const entryAddr = (ptr + fdOffset + i * fdStride) >>> 0;
						fds.push(isX64 ? Number(mem.readU64(entryAddr) & 0xffff_ffffn) >>> 0 : mem.readU32(entryAddr));
					}
					return fds;
				};
				const rd = readSet(readfds);
				const wr = readSet(writefds);
				const ex = readSet(exceptfds);
				const fail = (err: number): boolean => {
					this.unpark('select');
					this.wsaLastError = err;
					returnStdcall(cpu, SOCKET_ERROR, 5);
					return true;
				};
				if (rd.length + wr.length + ex.length === 0) return fail(WSAEINVAL);
				const all = new Set<GuestSocket>();
				for (const fd of [...rd, ...wr, ...ex]) {
					const sock = this.sockets.get(fd);
					if (!sock) return fail(WSAENOTSOCK);
					all.add(sock);
				}
				const timeoutMs = timeoutPtr === 0
					? -1
					: mem.readU32(timeoutPtr) * 1000 + Math.floor(mem.readU32((timeoutPtr + 4) >>> 0) / 1000);
				const evaluate = (): [number[], number[], number[]] => [
					rd.filter((fd) => this.isReadable(this.sockets.get(fd))),
					wr.filter((fd) => this.isWritable(this.sockets.get(fd))),
					ex.filter((fd) => this.hasFailed(this.sockets.get(fd))),
				];
				let [r, w, e] = evaluate();
				while (r.length + w.length + e.length === 0 && timeoutMs !== 0) {
					if (this.parkedTimedOut('select')) break;
					if (await this.blockOn('select', [...all], timeoutMs)) return true;
					[r, w, e] = evaluate();
					if (timeoutMs > 0) break;
				}
				this.unpark('select');
				const writeSet = (ptr: number, fds: number[]): void => {
					if (ptr === 0) return;
					mem.writeU32(ptr, fds.length);
					for (let i = 0; i < fds.length; i++) {
						const entryAddr = (ptr + fdOffset + i * fdStride) >>> 0;
						if (isX64) mem.writeU64(entryAddr, BigInt(fds[i] >>> 0));
						else mem.writeU32(entryAddr, fds[i]);
					}
				};
				writeSet(readfds, r);
				writeSet(writefds, w);
				writeSet(exceptfds, e);
				this.wsaLastError = 0;
				returnStdcall(cpu, r.length + w.length + e.length, 5);
				return true;
			}

			case '__WSAFDIsSet': {
				const isX64 = (cpu as unknown as { isX64?: boolean }).isX64 === true;
				const fdOffset = isX64 ? 8 : 4;
				const fdStride = isX64 ? 8 : 4;
				const s = readArg(cpu, 0) >>> 0;
				const set = readArg(cpu, 1);
				let found = 0;
				if (set !== 0) {
					const count = Math.min(MAX_FD_SET, mem.readU32(set));
					for (let i = 0; i < count; i++) {
						const entryAddr = (set + fdOffset + i * fdStride) >>> 0;
						const fd = isX64 ? Number(mem.readU64(entryAddr) & 0xffff_ffffn) >>> 0 : mem.readU32(entryAddr);
						if (fd === s) {
							found = 1;
							break;
						}
					}
				}
				returnStdcall(cpu, found, 2);
				return true;
			}

			case 'WSAAsyncSelect': {
				const s = readArg(cpu, 0);
				const hwnd = readArg(cpu, 1);
				const msg = readArg(cpu, 2);
				const mask = readArg(cpu, 3);
				const sock = this.sockets.get(s);
				if (!sock) {
					this.wsaLastError = WSAENOTSOCK;
					returnStdcall(cpu, SOCKET_ERROR, 4);
					return true;
				}
				// WSAAsyncSelect cancels WSAEventSelect and the other way round
				sock.eventHandle = 0;
				sock.eventMask = 0;
				sock.asyncHwnd = hwnd;
				sock.asyncMsg = msg;
				sock.asyncMask = hwnd !== 0 ? mask : 0;
				sock.asyncPosted = 0;
				if (sock.asyncMask !== 0) {
					sock.nonBlocking = true;
					if (sock.connected && !sock.shutdownSend) sock.writeArmed = true;
				}
				this.postAsyncSelect(sock);
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 4);
				return true;
			}

			case 'getservbyname':
			case 'getservbyport': {
				const byName = resolvedFn === 'getservbyname';
				const key = readArg(cpu, 0);
				const protoPtr = readArg(cpu, 1);
				const proto = protoPtr !== 0 ? mem.readCString(protoPtr).toLowerCase() : '';
				const entry = byName
					? WELL_KNOWN_SERVICES.find((e) => e[0] === mem.readCString(key).toLowerCase() && (proto === '' || e[2] === proto || e[2] === 'both'))
					: WELL_KNOWN_SERVICES.find((e) => e[1] === swap16(key) && (proto === '' || e[2] === proto || e[2] === 'both'));
				if (!entry) {
					this.wsaLastError = WSANO_DATA;
					returnStdcall(cpu, 0, 2);
					return true;
				}
				// struct servent (32-bit): s_name, s_aliases, s_port (network order), s_proto
				this.serventBufAddr ||= mem.heapAlloc(96, true);
				const base = this.serventBufAddr;
				const outProto = proto || (entry[2] === 'udp' ? 'udp' : 'tcp');
				mem.writeCString((base + 32) >>> 0, entry[0], 32);
				mem.writeCString((base + 64) >>> 0, outProto, 8);
				mem.writeU32((base + 16) >>> 0, 0);
				mem.writeU32(base, (base + 32) >>> 0);
				mem.writeU32((base + 4) >>> 0, (base + 16) >>> 0);
				mem.writeU16((base + 8) >>> 0, swap16(entry[1]));
				mem.writeU16((base + 10) >>> 0, 0);
				mem.writeU32((base + 12) >>> 0, (base + 64) >>> 0);
				this.wsaLastError = 0;
				returnStdcall(cpu, base, 2);
				return true;
			}

			case 'gethostbyaddr': {
				const addrPtr = readArg(cpu, 0);
				const len = readArg(cpu, 1) | 0;
				const type = readArg(cpu, 2) | 0;
				if (addrPtr === 0 || len < 4 || type !== AF_INET) {
					this.wsaLastError = addrPtr === 0 ? WSAEFAULT : WSAEAFNOSUPPORT;
					returnStdcall(cpu, 0, 3);
					return true;
				}
				const ip = mem.readU32(addrPtr);
				const name = (ip & 0xff) === 127 ? 'localhost' : ip === parseIpv4ToNetOrder(VIBE_ADAPTER_IPV4) ? this.hostname : this.ipToHost.get(ip);
				if (!name) {
					// no reverse zone behind the relay
					this.wsaLastError = WSAHOST_NOT_FOUND;
					returnStdcall(cpu, 0, 3);
					return true;
				}
				returnStdcall(cpu, this.writeHostent(mem, name, ip), 3);
				this.wsaLastError = 0;
				return true;
			}

			case 'WSAIsBlocking': {
				returnStdcall(cpu, 0, 0);
				return true;
			}

			case 'WSACancelBlockingCall': {
				this.wsaLastError = WSAEINVAL;
				returnStdcall(cpu, SOCKET_ERROR, 0);
				return true;
			}

			case 'WSASetBlockingHook':
			case 'WSAUnhookBlockingHook': {
				this.wsaLastError = WSAEOPNOTSUPP;
				returnStdcall(cpu, resolvedFn === 'WSASetBlockingHook' ? 0 : SOCKET_ERROR, resolvedFn === 'WSASetBlockingHook' ? 1 : 0);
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
				this.wsaLastError = 0;
				returnStdcall(cpu, this.writeHostent(mem, name || this.hostname, ip), 1);
				return true;
			}

			case 'getaddrinfo':
			case 'GetAddrInfoW': {
				const isWide = fn === 'GetAddrInfoW';
				const isX64 = (cpu as unknown as { isX64?: boolean }).isX64 === true;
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

				const hintFlags = hintsPtr !== 0 ? mem.readU32(hintsPtr) : 0;
				const hintFamily = hintsPtr !== 0 ? mem.readU32((hintsPtr + 4) >>> 0) : 0;
				const socktype = hintsPtr !== 0 ? mem.readU32((hintsPtr + 8) >>> 0) || SOCK_STREAM : SOCK_STREAM;
				const protocol = hintsPtr !== 0 ? mem.readU32((hintsPtr + 12) >>> 0) || (socktype === SOCK_DGRAM ? IPPROTO_UDP : IPPROTO_TCP) : IPPROTO_TCP;
				const port = this.parseServicePort(service);
				const gaiFail = (err: number): boolean => {
					if (isX64) mem.writeU64(resultPtr, 0n);
					else mem.writeU32(resultPtr, 0);
					this.wsaLastError = err;
					returnStdcall(cpu, err, 4);
					return true;
				};
				if (hintFamily !== 0 && hintFamily !== AF_INET && hintFamily !== AF_INET6) return gaiFail(WSAEAFNOSUPPORT);
				// a service name nobody knows is WSATYPE_NOT_FOUND, not port 0
				if (service.length > 0 && !/^\d+$/.test(service.trim()) && port === 0) return gaiFail(10109);
				const ipv6Bytes = parseIpv6ToBytes(node);
				// AI_NUMERICHOST: no name lookups, only literals
				if ((hintFlags & 0x04) !== 0 && node.length > 0 && ipv6Bytes === null && parseIpv4ToNetOrder(node) === null) {
					return gaiFail(WSAHOST_NOT_FOUND);
				}
				// the adapter is IPv4 only: a name asked for as AF_INET6 has no AAAA answer, so callers fall
				// back to IPv4 instead of creating an AF_INET6 socket that cannot exist
				if (hintFamily === AF_INET6 && ipv6Bytes === null && node.length > 0 && node.toLowerCase() !== 'localhost') {
					return gaiFail(WSANO_DATA);
				}
				const useIpv6 = ipv6Bytes !== null || hintFamily === AF_INET6;
				const family = useIpv6 ? AF_INET6 : AF_INET;
				const sockaddrLen = useIpv6 ? 28 : 16;

				const structAddr = mem.heapAlloc(isX64 ? 48 : 32, true);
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
					// no node: AI_PASSIVE asks for the wildcard address to bind, otherwise loopback
					const ip = node.length === 0 ? ((hintFlags & 0x01) !== 0 ? 0 : parseIpv4ToNetOrder('127.0.0.1')!) : this.resolveHostToNetIp(node);
					mem.writeU16((sockaddrAddr + 0) >>> 0, AF_INET);
					mem.writeU16((sockaddrAddr + 2) >>> 0, swap16(port));
					mem.writeU32((sockaddrAddr + 4) >>> 0, ip);
				}

				mem.writeU32((structAddr + 0x00) >>> 0, 0); // ai_flags
				mem.writeU32((structAddr + 0x04) >>> 0, family); // ai_family
				mem.writeU32((structAddr + 0x08) >>> 0, socktype); // ai_socktype
				mem.writeU32((structAddr + 0x0c) >>> 0, protocol); // ai_protocol
				if (isX64) {
					// ADDRINFOA / ADDRINFOW (64-bit x64, 48 bytes)
					mem.writeU64((structAddr + 0x10) >>> 0, BigInt(sockaddrLen)); // ai_addrlen
					mem.writeU64((structAddr + 0x18) >>> 0, BigInt(canonAddr)); // ai_canonname
					mem.writeU64((structAddr + 0x20) >>> 0, BigInt(sockaddrAddr)); // ai_addr
					mem.writeU64((structAddr + 0x28) >>> 0, 0n); // ai_next
					mem.writeU64(resultPtr, BigInt(structAddr));
				} else {
					// ADDRINFOA / ADDRINFOW (32-bit x86, 32 bytes)
					mem.writeU32((structAddr + 0x10) >>> 0, sockaddrLen); // ai_addrlen
					mem.writeU32((structAddr + 0x14) >>> 0, canonAddr); // ai_canonname
					mem.writeU32((structAddr + 0x18) >>> 0, sockaddrAddr); // ai_addr
					mem.writeU32((structAddr + 0x1c) >>> 0, 0); // ai_next
					mem.writeU32(resultPtr, structAddr);
				}

				this.addrInfoAllocs.set(structAddr, { structAddr, sockaddrAddr, canonAddr });
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 4);
				return true;
			}

			case 'freeaddrinfo':
			case 'FreeAddrInfoW': {
				const isX64 = (cpu as unknown as { isX64?: boolean }).isX64 === true;
				let cur = readArg(cpu, 0);
				while (cur !== 0) {
					const next = isX64
						? Number(mem.readU64((cur + 0x28) >>> 0) & 0xffff_ffffn) >>> 0
						: mem.readU32((cur + 0x1c) >>> 0);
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
				const pollTimeout = readArg(cpu, 2) | 0;
				const fail = (err: number): boolean => {
					this.unpark('WSAPoll');
					this.wsaLastError = err;
					returnStdcall(cpu, SOCKET_ERROR, 3);
					return true;
				};
				if (fds === 0) return fail(WSAEINVAL);
				if (fdArray === 0) return fail(WSAEFAULT);
				const isX64 = (cpu as unknown as { isX64?: boolean }).isX64 === true;
				const pollStride = isX64 ? 16 : 8;
				const eventsOffset = isX64 ? 8 : 4;
				const reventsOffset = isX64 ? 10 : 6;
				const readPollFd = (addr: number): number =>
					isX64 ? Number(mem.readU64(addr) & 0xffff_ffffn) >>> 0 : mem.readU32(addr);
				const count = Math.min(fds, MAX_FD_SET);
				const evaluate = (write: boolean): number => {
					let ready = 0;
					for (let i = 0; i < count; i++) {
						const entryAddr = (fdArray + i * pollStride) >>> 0;
						const fd = readPollFd(entryAddr);
						const events = mem.readU16((entryAddr + eventsOffset) >>> 0);
						let revents = 0;
						if (fd !== INVALID_SOCKET && (fd | 0) >= 0) {
							const sock = this.sockets.get(fd);
							if (!sock) {
								revents = POLLNVAL;
							} else {
								if ((events & (POLLRDNORM | POLLRDBAND)) !== 0 && this.isReadable(sock)) revents |= POLLRDNORM;
								if ((events & POLLWRNORM) !== 0 && this.isWritable(sock)) revents |= POLLWRNORM;
								// a refused connect is POLLHUP|POLLERR, as Windows 10 2004 and later report it
								if (this.hasFailed(sock)) revents |= POLLHUP | POLLERR;
								else if (sock.type === SOCK_STREAM && !sock.listening && sock.shutdownRecv && this.recvHeld(sock) === 0) revents |= POLLHUP;
							}
						}
						if (write) mem.writeU16((entryAddr + reventsOffset) >>> 0, revents & 0xffff);
						if (revents !== 0) ready++;
					}
					return ready;
				};
				let ready = evaluate(false);
				const socks: GuestSocket[] = [];
				for (let i = 0; i < count; i++) {
					const sock = this.sockets.get(readPollFd((fdArray + i * pollStride) >>> 0));
					if (sock) socks.push(sock);
				}
				const timeoutMs = pollTimeout < 0 ? -1 : pollTimeout;
				while (ready === 0 && timeoutMs !== 0) {
					if (this.parkedTimedOut('WSAPoll')) break;
					if (await this.blockOn('WSAPoll', socks, timeoutMs)) return true;
					ready = evaluate(false);
					if (timeoutMs > 0) break;
				}
				this.unpark('WSAPoll');
				ready = evaluate(true);
				this.wsaLastError = 0;
				returnStdcall(cpu, ready, 3);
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

			case 'WSASetEvent':
			case 'WSAResetEvent': {
				const hEvent = readArg(cpu, 0);
				const set = resolvedFn === 'WSASetEvent';
				const ev = this.wsaEvents.get(hEvent);
				let ok = false;
				if (ev) {
					ev.signaled = set;
					ok = true;
				} else {
					// a CreateEvent handle: WSAEVENT is a kernel event on Windows
					ok = (set ? this.hooks.setEvent?.(hEvent) : this.hooks.resetEvent?.(hEvent)) ?? false;
				}
				if (set) this.pulseEvents();
				this.wsaLastError = ok ? 0 : ERROR_INVALID_HANDLE;
				returnStdcall(cpu, ok ? 1 : 0, 1);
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
				if (hEventObject === 0 && lNetworkEvents !== 0) {
					this.wsaLastError = WSAEINVAL;
					returnStdcall(cpu, SOCKET_ERROR, 3);
					return true;
				}
				// WSAEventSelect cancels WSAAsyncSelect
				sock.asyncHwnd = 0;
				sock.asyncMask = 0;
				sock.asyncPosted = 0;
				sock.eventHandle = hEventObject;
				sock.eventMask = lNetworkEvents;
				if (hEventObject !== 0 && lNetworkEvents !== 0) {
					sock.nonBlocking = true;
					// selecting again records FD_WRITE when a send would go through now
					if (sock.connected && !sock.connecting && !sock.shutdownSend) sock.writeArmed = true;
					const ev = this.wsaEvents.get(hEventObject);
					if (ev) {
						ev.socketHandle = s;
						ev.networkEvents = lNetworkEvents;
					}
					this.signalSocketEvent(sock);
				}
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 3);
				return true;
			}

			case 'WSAWaitForMultipleEvents': {
				const cEvents = readArg(cpu, 0) >>> 0;
				const lphEvents = readArg(cpu, 1);
				const fWaitAll = readArg(cpu, 2) !== 0;
				const dwTimeout = readArg(cpu, 3) >>> 0;
				const fAlertable = readArg(cpu, 4) !== 0;
				const finish = (v: number): boolean => {
					this.unpark('WSAWaitForMultipleEvents');
					this.wsaLastError = v === WSA_WAIT_FAILED ? this.wsaLastError : 0;
					returnStdcall(cpu, v >>> 0, 5);
					return true;
				};
				if (cEvents === 0 || cEvents > 64 || lphEvents === 0) {
					this.wsaLastError = WSAEINVAL;
					return finish(WSA_WAIT_FAILED);
				}
				const isX64 = (cpu as unknown as { isX64?: boolean }).isX64 === true;
				const evStride = isX64 ? 8 : 4;
				const handles: number[] = [];
				for (let i = 0; i < cEvents; i++) {
					const entryAddr = (lphEvents + i * evStride) >>> 0;
					handles.push(isX64 ? Number(mem.readU64(entryAddr) & 0xffff_ffffn) >>> 0 : mem.readU32(entryAddr));
				}
				const pollOne = (h: number): boolean => {
					const ev = this.wsaEvents.get(h);
					if (!ev) return false;
					if (ev.signaled) return true;
					// a socket selected on this event may have news the relay callback has not pushed yet
					for (const sock of this.sockets.values()) {
						if (sock.eventHandle === h && (this.computeSocketNetworkEvents(sock) & sock.eventMask) !== 0) {
							ev.signaled = true;
							return true;
						}
					}
					return false;
				};
				const poll = async (): Promise<number> => {
					const ready: boolean[] = [];
					for (const h of handles) {
						let r = pollOne(h);
						// kernel events go through the host's wait, without blocking
						if (!r && !this.wsaEvents.has(h) && this.hooks.pollEvent) r = await this.hooks.pollEvent(h);
						ready.push(r);
					}
					if (fWaitAll) return ready.every(Boolean) ? WSA_WAIT_EVENT_0 : -1;
					const first = ready.indexOf(true);
					return first >= 0 ? WSA_WAIT_EVENT_0 + first : -1;
				};
				const runRoutines = (): boolean => {
					if (!fAlertable || this.completionQueue.length === 0) return false;
					this.runCompletionRoutines(cpu, onHleThunk);
					return true;
				};
				if (runRoutines()) return finish(WSA_WAIT_IO_COMPLETION);
				let r = await poll();
				const timeoutMs = dwTimeout === 0xffff_ffff ? -1 : dwTimeout;
				const socks = [...this.sockets.values()].filter((s) => s.eventHandle !== 0 && handles.includes(s.eventHandle));
				while (r < 0 && timeoutMs !== 0) {
					if (this.parkedTimedOut('WSAWaitForMultipleEvents')) break;
					if (await this.blockOn('WSAWaitForMultipleEvents', [...socks, this.eventPulse], timeoutMs)) return true;
					if (runRoutines()) return finish(WSA_WAIT_IO_COMPLETION);
					r = await poll();
					if (timeoutMs > 0) break;
				}
				return finish(r >= 0 ? r : WSA_WAIT_TIMEOUT);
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
				if (lpNetworkEvents === 0) {
					this.wsaLastError = WSAEFAULT;
					returnStdcall(cpu, SOCKET_ERROR, 3);
					return true;
				}
				const active = this.computeSocketNetworkEvents(sock) & (sock.eventMask || 0xffff);
				// WSANETWORKEVENTS: lNetworkEvents, then iErrorCode[FD_MAX_EVENTS = 10]
				mem.zero(lpNetworkEvents, 44);
				mem.writeU32(lpNetworkEvents, active >>> 0);
				if ((active & FD_CONNECT) !== 0) {
					mem.writeU32((lpNetworkEvents + 4 + FD_CONNECT_BIT * 4) >>> 0, sock.pendingError);
					sock.connectEventPending = false;
				}
				if ((active & FD_CLOSE) !== 0) {
					mem.writeU32((lpNetworkEvents + 4 + FD_CLOSE_BIT * 4) >>> 0, this.streamErrorFor(sock));
					sock.closeReported = true;
				}
				// the edge events are now reported; FD_READ and FD_ACCEPT stay while data or peers wait
				if ((active & FD_WRITE) !== 0) sock.writeArmed = false;
				if (hEventObject !== 0) {
					const ev = this.wsaEvents.get(hEventObject);
					if (ev) ev.signaled = false;
					else this.hooks.resetEvent?.(hEventObject);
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
					this.pullStream(sock);
					mem.writeU32(outBuf, this.recvHeld(sock));
					if (bytesRetPtr !== 0) mem.writeU32(bytesRetPtr, 4);
					this.wsaLastError = 0;
					returnStdcall(cpu, 0, 9);
					return true;
				}
				if (cmd === SIO_GET_EXTENSION_FUNCTION_POINTER) {
					// no ConnectEx/AcceptEx thunks: callers fall back to connect/accept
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
				const fail = (err: number): boolean => {
					this.wsaLastError = err;
					returnStdcall(cpu, SOCKET_ERROR, 2);
					return true;
				};
				if (!sock) return fail(WSAENOTSOCK);
				if (how < 0 || how > 2) return fail(WSAEINVAL);
				if (sock.type === SOCK_STREAM && !sock.connected) return fail(WSAENOTCONN);
				// Wisp has no half close: SD_SEND only stops further sends, so a request/response
				// client that shuts its sending side still gets the reply
				if (how === 0 || how === 2) sock.localShutRecv = true;
				if (how === 1 || how === 2) {
					sock.shutdownSend = true;
					this.releaseTlsHandshakeSlot(sock);
				}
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
				// an unbound socket has no name yet
				if (!sock.bound) {
					this.wsaLastError = WSAEINVAL;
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
				const fWait = readArg(cpu, 3) !== 0;
				const flagsPtr = readArg(cpu, 4);
				const sock = this.sockets.get(s);
				const fail = (err: number): boolean => {
					this.unpark('WSAGetOverlappedResult');
					this.wsaLastError = err;
					returnStdcall(cpu, 0, 5);
					return true;
				};
				if (overlappedPtr === 0) return fail(WSAEFAULT);
				// STATUS_PENDING: the receive is still queued on the socket
				while (mem.readU32(overlappedPtr) === 0x0000_0103) {
					if (!sock) return fail(WSAENOTSOCK);
					if (!fWait) return fail(WSA_IO_INCOMPLETE);
					if (await this.blockOn('WSAGetOverlappedResult', [sock], -1)) return true;
				}
				this.unpark('WSAGetOverlappedResult');
				const bytesOff = this.lastIsX64 ? 8 : 4;
				const flagsOff = this.lastIsX64 ? 16 : 8;
				if (transferPtr !== 0) mem.writeU32(transferPtr, mem.readU32((overlappedPtr + bytesOff) >>> 0));
				if (flagsPtr !== 0) mem.writeU32(flagsPtr, mem.readU32((overlappedPtr + flagsOff) >>> 0));
				const err = this.overlappedErrors.get(overlappedPtr) ?? 0;
				this.overlappedErrors.delete(overlappedPtr);
				if (mem.readU32(overlappedPtr) !== 0) return fail(err || WSAECONNRESET);
				this.wsaLastError = 0;
				returnStdcall(cpu, 1, 5);
				return true;
			}

			default:
				return false;
		}
	}

	// level events (FD_READ, FD_ACCEPT) while they hold, edge events (FD_CONNECT, FD_WRITE,
	// FD_CLOSE) until reported
	private computeSocketNetworkEvents(sock: GuestSocket, pull = true): number {
		let events = 0;
		if (pull) this.pullStream(sock);
		this.settleConnect(sock);
		const hasData = sock.type === SOCK_DGRAM ? this.hasDatagram(sock) : this.recvHeld(sock) > 0;
		if (hasData) events |= FD_READ;
		if (sock.backlog.length > 0) events |= FD_ACCEPT;
		if (sock.writeArmed && (sock.connected || sock.type === SOCK_DGRAM) && !sock.shutdownSend) events |= FD_WRITE;
		if (sock.connectEventPending) events |= FD_CONNECT;
		const remoteGone = sock.shutdownRecv || (sock.stream?.closed ?? false);
		if (!sock.closeReported && sock.type === SOCK_STREAM && remoteGone && !hasData && sock.connected) events |= FD_CLOSE;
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
					res = await this.transport.fetch(rewriteWinNetUrl(easy.url), { method, headers, body });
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
