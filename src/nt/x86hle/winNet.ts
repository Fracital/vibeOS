// Win32 networking HLE for winhttp.dll, wininet.dll, ws2_32.dll, wsock32.dll, and libcurl.dll.
// Uses a pluggable WinNetTransport so browser runs can route through stompFetch / Wisp
// while Node and unit tests default to globalThis.fetch or a mock transport.

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';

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
}

export type ReadArgFn = (cpu: X86Cpu, index: number) => number;
export type ReturnStdcallFn = (cpu: X86Cpu, retVal: number, argCount: number) => void;

// Win32 error codes used by WinHTTP, WinINet, and Winsock
const ERROR_INVALID_HANDLE = 6;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_INSUFFICIENT_BUFFER = 122;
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
const SOCK_STREAM = 1;
const IPPROTO_TCP = 6;
const MSG_PEEK = 0x02;
const FIONREAD = 0x4004_667f;
const FIONBIO = 0x8004_667e;

const WSAEFAULT = 10014;
const WSAEINVAL = 10022;
const WSAEWOULDBLOCK = 10035;
const WSAENOTSOCK = 10038;
const WSAHOST_NOT_FOUND = 11001;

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
	remotePort: number;
	options: Map<string, Uint8Array>;
	sendBuf: Uint8Array;
	recvBuf: Uint8Array;
	recvOffset: number;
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

	// libcurl state
	private nextCurlHandle = 0x4100_0100;
	private readonly curlHandles = new Map<number, CurlEasyHandle>();
	private readonly curlSlistNodes = new Set<number>();
	private curlVersionStrAddr = 0;
	private readonly curlErrorStrAddrs = new Map<number, number>();

	constructor(transport?: WinNetTransport) {
		this.transport = transport ?? createDefaultWinNetTransport();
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

			case 'WinHttpCheckPlatform': {
				mem.setLastError(0);
				returnStdcall(cpu, 1, 0);
				return true;
			}

			default:
				return false;
		}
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
				const ok = await this.executeRequest(req);
				if (!ok) {
					this.handles.delete(req.handle);
					mem.setLastError(ERROR_WINHTTP_CANNOT_CONNECT);
					returnStdcall(cpu, 0, 6);
					return true;
				}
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
				const ok = await this.executeRequest(req);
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

			case 'InternetGetConnectedState': {
				const flagsPtr = readArg(cpu, 0);
				if (flagsPtr !== 0) {
					mem.writeU32(flagsPtr, INTERNET_CONNECTION_LAN);
				}
				mem.setLastError(0);
				returnStdcall(cpu, 1, 2);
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
		} catch {
			// Leave recvBuf unchanged so recv reports EOF
		}
	}

	private async dispatchWinsock(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): Promise<boolean> {
		switch (fn) {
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
					remotePort: 0,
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
				sock.remoteHost = this.ipToHost.get(netIp) ?? formatNetOrderIpv4(netIp);
				sock.connected = true;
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
				const remaining = Math.max(0, sock.recvBuf.byteLength - sock.recvOffset);
				if (remaining === 0) {
					if (sock.nonBlocking && sock.recvBuf.byteLength === 0) {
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

			case 'closesocket': {
				const s = readArg(cpu, 0);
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
				let ready = 0;

				if (readfds !== 0) {
					const count = Math.min(64, mem.readU32(readfds));
					const kept: number[] = [];
					for (let i = 0; i < count; i++) {
						const fd = mem.readU32((readfds + 4 + i * 4) >>> 0);
						const sock = this.sockets.get(fd);
						if (sock && (sock.recvOffset < sock.recvBuf.byteLength || !sock.nonBlocking)) {
							kept.push(fd);
						}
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

			case 'getaddrinfo': {
				const nodePtr = readArg(cpu, 0);
				const servicePtr = readArg(cpu, 1);
				const hintsPtr = readArg(cpu, 2);
				const resultPtr = readArg(cpu, 3);
				if (resultPtr === 0) {
					this.wsaLastError = WSAEINVAL;
					returnStdcall(cpu, WSAEINVAL, 4);
					return true;
				}
				const node = nodePtr !== 0 ? mem.readCString(nodePtr) : '';
				const service = servicePtr !== 0 ? mem.readCString(servicePtr) : '';
				if (node.length === 0 && service.length === 0) {
					this.wsaLastError = WSAHOST_NOT_FOUND;
					returnStdcall(cpu, WSAHOST_NOT_FOUND, 4);
					return true;
				}

				const ip = this.resolveHostToNetIp(node);
				const port = this.parseServicePort(service);
				const socktype = hintsPtr !== 0 ? mem.readU32((hintsPtr + 8) >>> 0) || SOCK_STREAM : SOCK_STREAM;
				const protocol = hintsPtr !== 0 ? mem.readU32((hintsPtr + 12) >>> 0) || IPPROTO_TCP : IPPROTO_TCP;

				const structAddr = mem.heapAlloc(32, true);
				const sockaddrAddr = mem.heapAlloc(16, true);
				const canonName = node || this.hostname;
				const canonAddr = mem.heapAlloc(canonName.length + 1, true);
				mem.writeCString(canonAddr, canonName);

				// sockaddr_in
				mem.writeU16((sockaddrAddr + 0) >>> 0, AF_INET);
				mem.writeU16((sockaddrAddr + 2) >>> 0, swap16(port));
				mem.writeU32((sockaddrAddr + 4) >>> 0, ip);

				// ADDRINFOA (32-bit x86)
				mem.writeU32((structAddr + 0x00) >>> 0, 0); // ai_flags
				mem.writeU32((structAddr + 0x04) >>> 0, AF_INET); // ai_family
				mem.writeU32((structAddr + 0x08) >>> 0, socktype); // ai_socktype
				mem.writeU32((structAddr + 0x0c) >>> 0, protocol); // ai_protocol
				mem.writeU32((structAddr + 0x10) >>> 0, 16); // ai_addrlen
				mem.writeU32((structAddr + 0x14) >>> 0, canonAddr); // ai_canonname
				mem.writeU32((structAddr + 0x18) >>> 0, sockaddrAddr); // ai_addr
				mem.writeU32((structAddr + 0x1c) >>> 0, 0); // ai_next

				this.addrInfoAllocs.set(structAddr, { structAddr, sockaddrAddr, canonAddr });
				mem.writeU32(resultPtr, structAddr);
				this.wsaLastError = 0;
				returnStdcall(cpu, 0, 4);
				return true;
			}

			case 'freeaddrinfo': {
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
