// Zero-overhead in-worker Wisp v1 TCP/UDP/DHCP/ARP/ICMP/DNS network stack for vibeDOS.
// Attaches directly to Ne2000Nic inside the worker thread with zero main-thread hops,
// preallocated scratch buffers, unrolled 16-bit checksums, in-memory TTL DNS caching,
// Wisp CONTINUE flow-control credit tracking, and coalesced RX interrupt delivery.

import type { Ne2000Nic } from './ne2000';
import { getRelayUrl, isKnownRelay, PRIMARY_RELAY, RELAY_ENDPOINTS, RELAY_PROBE_TIMEOUT_MS, reportRelayFailure } from '../dom/relayEndpoints';

export const DEFAULT_WISP_URL = PRIMARY_RELAY;

export const GUEST_IP = 0x0A00020F; // 10.0.2.15
export const GATEWAY_IP = 0x0A000202; // 10.0.2.2
export const DNS_IP = 0x0A000203; // 10.0.2.3
export const HTTP_PROXY_PORT = 8080; // 10.0.2.2:8080 HTTP/1.1 TLS-offloading proxy
export const SUBNET_MASK = 0xFFFFFF00; // 255.255.255.0
export const UPSTREAM_DNS_IP_STR = '1.1.1.1';
export const GATEWAY_MAC = new Uint8Array([0x52, 0x55, 0x0A, 0x00, 0x02, 0x02]);
const BROADCAST_MAC = new Uint8Array([0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]);

// Ethernet / IP / Transport constants
const ETH_HDR_LEN = 14;
const ETH_TYPE_IPV4 = 0x0800;
const ETH_TYPE_ARP = 0x0806;

const IP_HDR_LEN = 20;
const IP_PROTO_ICMP = 1;
const IP_PROTO_TCP = 6;
const IP_PROTO_UDP = 17;

const UDP_HDR_LEN = 8;
const TCP_HDR_LEN = 20;
const TCP_MSS = 1460;
const TCP_WINDOW = 65535;

const TCP_FLAG_FIN = 0x01;
const TCP_FLAG_SYN = 0x02;
const TCP_FLAG_RST = 0x04;
const TCP_FLAG_PSH = 0x08;
const TCP_FLAG_ACK = 0x10;

// Wisp v1 binary protocol packet types
export const WISP_CONNECT = 0x01;
export const WISP_DATA = 0x02;
export const WISP_CONTINUE = 0x03;
export const WISP_CLOSE = 0x04;

export const WISP_STREAM_TCP = 0x01;
export const WISP_STREAM_UDP = 0x02;

const WISP_CLOSE_VOLUNTARY = 0x02;
const DEFAULT_WISP_BUFFER_SIZE = 127;
const MAX_PENDING_WISP_CHUNKS = 256;
const MAX_DNS_CACHE_ENTRIES = 512;
const MAX_DNS_TTL_SEC = 300;
const MAX_UDP_FLOWS = 128;

export interface WebSocketLike {
	binaryType: string;
	readonly readyState: number;
	onopen: ((ev?: unknown) => void) | null;
	onmessage: ((ev: { data: unknown }) => void) | null;
	onerror: ((ev?: unknown) => void) | null;
	onclose: ((ev?: unknown) => void) | null;
	send(data: Uint8Array | ArrayBuffer): void;
	close(code?: number, reason?: string): void;
}

export interface ProxyHttpRequest {
	method: string;
	url: string;
	headers: Record<string, string>;
	body?: Uint8Array;
}

export interface ProxyHttpResponse {
	status: number;
	statusText: string;
	headers: Record<string, string>;
	body: Uint8Array;
}

export interface WispNetworkStackOptions {
	wispUrl?: string;
	webSocketFactory?: (url: string) => WebSocketLike;
	httpFetcher?: (req: ProxyHttpRequest) => Promise<ProxyHttpResponse>;
	now?: () => number;
}

interface HttpProxyState {
	mode: 'reading' | 'fetching' | 'tunnel';
	chunks: Uint8Array[];
	bufferedBytes: number;
	headerEnd: number;
	contentLength: number;
	method: string;
	target: string;
	headers: Record<string, string>;
}

interface TcpConn {
	kind: 'tcp';
	key: string;
	streamId: number;
	guestIp: number;
	guestPort: number;
	remoteIp: number;
	remotePort: number;
	guestSeq: number; // Next expected sequence number from guest
	hostSeq: number; // Next sequence number we will send to guest
	state: 'SYN_RCVD' | 'ESTABLISHED' | 'FIN_WAIT' | 'CLOSED';
	wispCredit: number;
	wispPending: Uint8Array[];
	rxQueue: Uint8Array[];
	rxOffset: number;
	rxCloseFlags: number;
	proxy?: HttpProxyState;
}

interface UdpFlow {
	kind: 'udp';
	key: string;
	streamId: number;
	guestIp: number;
	guestPort: number;
	remoteIp: number; // IP presented to guest (e.g. 10.0.2.3 for DNS)
	remotePort: number;
	isDns: boolean;
	pendingDnsKey: string | null;
	wispCredit: number;
	wispPending: Uint8Array[];
	lastUsedMs: number;
}

interface DnsCacheEntry {
	response: Uint8Array;
	expiresAtMs: number;
}

// Fast unrolled 16-bit Internet checksum accumulator (big-endian words, zero allocations).
export function checksumAccum(buf: Uint8Array, offset: number, length: number, initialSum = 0): number {
	let sum = initialSum >>> 0;
	let i = offset;
	const end8 = offset + (length & ~7);
	while (i < end8) {
		sum +=
			((buf[i] << 8) | buf[i + 1]) +
			((buf[i + 2] << 8) | buf[i + 3]) +
			((buf[i + 4] << 8) | buf[i + 5]) +
			((buf[i + 6] << 8) | buf[i + 7]);
		i += 8;
	}
	const end2 = offset + (length & ~1);
	while (i < end2) {
		sum += (buf[i] << 8) | buf[i + 1];
		i += 2;
	}
	if ((length & 1) !== 0) {
		sum += buf[i] << 8;
	}
	return sum >>> 0;
}

export function checksumFinish(sum: number): number {
	let s = sum >>> 0;
	while ((s >>> 16) !== 0) {
		s = (s & 0xFFFF) + (s >>> 16);
	}
	return (~s) & 0xFFFF;
}

export function ipv4Checksum(buf: Uint8Array, ipOff: number, ihlBytes = IP_HDR_LEN): number {
	return checksumFinish(checksumAccum(buf, ipOff, ihlBytes, 0));
}

export function transportChecksum(
	buf: Uint8Array,
	srcIp: number,
	dstIp: number,
	proto: number,
	l4Off: number,
	l4Len: number
): number {
	const pseudo =
		((srcIp >>> 16) & 0xFFFF) +
		(srcIp & 0xFFFF) +
		((dstIp >>> 16) & 0xFFFF) +
		(dstIp & 0xFFFF) +
		(proto & 0xFF) +
		(l4Len & 0xFFFF);
	return checksumFinish(checksumAccum(buf, l4Off, l4Len, pseudo));
}

function formatIpv4(ip: number): string {
	return `${(ip >>> 24) & 0xFF}.${(ip >>> 16) & 0xFF}.${(ip >>> 8) & 0xFF}.${ip & 0xFF}`;
}

function parseDnsQuestion(buf: Uint8Array, off: number, len: number): { name: string; qtype: number; qclass: number; endOff: number } | null {
	if (len < 12) return null;
	const qdcount = (buf[off + 4] << 8) | buf[off + 5];
	if (qdcount !== 1) return null;

	let p = off + 12;
	const end = off + len;
	const labels: string[] = [];
	let safety = 0;
	while (p < end && safety < 64) {
		safety++;
		const labelLen = buf[p++];
		if (labelLen === 0) break;
		if ((labelLen & 0xC0) !== 0) return null; // compressed question not expected
		if (p + labelLen > end) return null;
		let s = '';
		for (let i = 0; i < labelLen; i++) {
			s += String.fromCharCode(buf[p + i]);
		}
		labels.push(s.toLowerCase());
		p += labelLen;
	}
	if (p + 4 > end) return null;
	const qtype = (buf[p] << 8) | buf[p + 1];
	const qclass = (buf[p + 2] << 8) | buf[p + 3];
	return { name: labels.join('.'), qtype, qclass, endOff: p + 4 };
}

function skipDnsName(buf: Uint8Array, p: number, end: number): number {
	let safety = 0;
	while (p < end && safety < 128) {
		safety++;
		const b = buf[p];
		if (b === 0) return p + 1;
		if ((b & 0xC0) === 0xC0) return p + 2 <= end ? p + 2 : -1;
		p += 1 + b;
	}
	return -1;
}

function extractDnsMinTtl(buf: Uint8Array, off: number, len: number): number {
	if (len < 12) return 0;
	const flags = (buf[off + 2] << 8) | buf[off + 3];
	const rcode = flags & 0x0F;
	if (rcode !== 0) return 0;
	const qdcount = (buf[off + 4] << 8) | buf[off + 5];
	const ancount = (buf[off + 6] << 8) | buf[off + 7];
	if (ancount === 0) return 0;

	const end = off + len;
	let p = off + 12;
	for (let q = 0; q < qdcount; q++) {
		p = skipDnsName(buf, p, end);
		if (p < 0 || p + 4 > end) return 0;
		p += 4;
	}

	let minTtl = MAX_DNS_TTL_SEC;
	let found = false;
	for (let a = 0; a < ancount; a++) {
		p = skipDnsName(buf, p, end);
		if (p < 0 || p + 10 > end) break;
		const ttl = ((buf[p + 4] << 24) | (buf[p + 5] << 16) | (buf[p + 6] << 8) | buf[p + 7]) >>> 0;
		const rdlen = (buf[p + 8] << 8) | buf[p + 9];
		p += 10 + rdlen;
		if (p > end) break;
		if (ttl > 0 && ttl < minTtl) minTtl = ttl;
		found = true;
	}
	return found ? Math.max(1, Math.min(MAX_DNS_TTL_SEC, minTtl)) : 0;
}

const MAX_PROXY_REQUEST_BYTES = 2 * 1024 * 1024;
const HOP_BY_HOP_HEADERS = new Set([
	'connection',
	'keep-alive',
	'proxy-authenticate',
	'proxy-authorization',
	'te',
	'trailer',
	'transfer-encoding',
	'upgrade',
	'content-encoding',
	'content-length',
	'strict-transport-security',
	'content-security-policy',
	'content-security-policy-report-only',
]);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('latin1');

function concatChunks(chunks: Uint8Array[], totalLen: number): Uint8Array {
	if (chunks.length === 1 && chunks[0].length === totalLen) return chunks[0];
	const out = new Uint8Array(totalLen);
	let off = 0;
	for (const c of chunks) {
		out.set(c, off);
		off += c.length;
	}
	return out;
}

function findHeaderEnd(buf: Uint8Array): number {
	for (let i = 0; i + 3 < buf.length; i++) {
		if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) {
			return i + 4;
		}
	}
	return -1;
}

function defaultProxyHttpFetcher(req: ProxyHttpRequest): Promise<ProxyHttpResponse> {
	const doFetch = async (url: string): Promise<ProxyHttpResponse> => {
		const g = globalThis as unknown as {
			libcurl?: { ready?: boolean; fetch?: (input: string, init?: RequestInit) => Promise<Response> };
		};
		const fetchImpl =
			g.libcurl && g.libcurl.ready && typeof g.libcurl.fetch === 'function'
				? g.libcurl.fetch.bind(g.libcurl)
				: globalThis.fetch.bind(globalThis);
		const headers: Record<string, string> = {};
		for (const [k, v] of Object.entries(req.headers)) {
			const lower = k.toLowerCase();
			if (
				lower === 'host' ||
				lower === 'proxy-connection' ||
				lower === 'connection' ||
				lower === 'accept-encoding' ||
				lower === 'content-length'
			) {
				continue;
			}
			headers[k] = v;
		}
		const init: RequestInit = {
			method: req.method,
			headers,
			redirect: 'follow',
		};
		if (req.body && req.body.length > 0 && req.method !== 'GET' && req.method !== 'HEAD') {
			init.body = req.body.slice();
		}
		const resp = await fetchImpl(url, init);
		const respHeaders: Record<string, string> = {};
		resp.headers.forEach((value, key) => {
			respHeaders[key.toLowerCase()] = value;
		});
		const body = req.method === 'HEAD' ? new Uint8Array(0) : new Uint8Array(await resp.arrayBuffer());
		return {
			status: resp.status,
			statusText: resp.statusText || 'OK',
			headers: respHeaders,
			body,
		};
	};

	return doFetch(req.url);
}

function buildProxyLandingHtml(wispUrl: string): string {
	return [
		'<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN">',
		'<html><head><title>vibeDOS Wisp HTTP/HTTPS Gateway</title></head>',
		'<body bgcolor="#ffffff" text="#111111" link="#0000cc" vlink="#551a8b">',
		'<h1>vibeDOS Wisp HTTP/1.1 TLS-Offloading Proxy</h1>',
		'<p>Gateway active at <b>10.0.2.2:8080</b> over Wisp relay <code>' + wispUrl + '</code>.</p>',
		'<p>Configure your retro browser HTTP proxy to <b>10.0.2.2</b> port <b>8080</b>. Plain <code>http://</code> requests are automatically upgraded to modern TLS 1.3 HTTPS over Wisp and returned as clean HTTP/1.1 HTML.</p>',
		'<h2>Quick Test Links</h2>',
		'<ul>',
		'<li><a href="http://example.com/">Example Domain (HTTPS via proxy)</a></li>',
		'<li><a href="http://frogfind.com/">FrogFind Retro Search</a></li>',
		'<li><a href="http://68k.news/">68k.news Headlines</a></li>',
		'<li><a href="http://theoldnet.com/">The Old Net</a></li>',
		'</ul>',
		'<p>Mount the vibeOS Networking &amp; Browser Tools Disk (<b>D:</b>) and open <code>D:\\BROWSERS.HTM</code> for browser downloads and DOS/Win3.1 configs.</p>',
		'</body></html>',
	].join('\r\n');
}

export class WispNetworkStack {
	readonly nic: Ne2000Nic;
	// a custom relay URL sticks; the public endpoints fail over through src/dom/relayEndpoints.ts
	private readonly fixedWispUrl: string | null;
	private connectedWispUrl: string | null = null;
	private failoverAttempts = 0;

	private readonly wsFactory: (url: string) => WebSocketLike;
	private readonly httpFetcher: (req: ProxyHttpRequest) => Promise<ProxyHttpResponse>;
	private readonly now: () => number;

	// Single preallocated scratch buffers (zero per-packet heap allocations)
	private readonly txBuf = new Uint8Array(2048);
	private readonly txView = new DataView(this.txBuf.buffer);
	private readonly wispBuf = new Uint8Array(2048);
	private readonly wispView = new DataView(this.wispBuf.buffer);
	private readonly guestMac = new Uint8Array(6);

	private ws: WebSocketLike | null = null;
	private wsOpen = false;
	private closed = false;
	private initialBufferSize = DEFAULT_WISP_BUFFER_SIZE;
	private nextStreamId = 1;
	private nextIpId = 1;

	private readonly pendingWireFrames: Uint8Array[] = [];
	private readonly tcpByKey = new Map<string, TcpConn>();
	private readonly udpByKey = new Map<string, UdpFlow>();
	private readonly streamsById = new Map<number, TcpConn | UdpFlow>();
	private readonly dnsCache = new Map<string, DnsCacheEntry>();

	constructor(nic: Ne2000Nic, options?: WispNetworkStackOptions) {
		this.nic = nic;
		const requested = options?.wispUrl || null;
		this.fixedWispUrl = requested && !isKnownRelay(requested) ? requested : null;
		this.now = options?.now ?? (() => Date.now());
		this.wsFactory =
			options?.webSocketFactory ??
			((url: string) => new WebSocket(url) as unknown as WebSocketLike);
		this.httpFetcher = options?.httpFetcher ?? defaultProxyHttpFetcher;
		this.guestMac.set(nic.mac);
		nic.onTxFrame = (frame) => this.handleGuestFrame(frame);
		nic.onRxRingFreed = () => this.drainAllTcpRx();
	}

	get wispUrl(): string {
		return this.fixedWispUrl ?? this.connectedWispUrl ?? getRelayUrl();
	}

	get dnsCacheSize(): number {
		return this.dnsCache.size;
	}

	clearDnsCache(): void {
		this.dnsCache.clear();
	}

	close(): void {
		this.closed = true;
		if (this.nic.onTxFrame) {
			this.nic.onTxFrame = null;
		}
		if (this.nic.onRxRingFreed) {
			this.nic.onRxRingFreed = null;
		}
		this.teardownStreams(false);
		this.pendingWireFrames.length = 0;
		if (this.ws) {
			try {
				this.ws.onopen = null;
				this.ws.onmessage = null;
				this.ws.onerror = null;
				this.ws.onclose = null;
				this.ws.close();
			} catch {
				// Ignore close errors during teardown.
			}
			this.ws = null;
			this.wsOpen = false;
		}
	}

	private ensureWebSocket(): void {
		if (this.closed) return;
		if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) {
			return;
		}
		const url = this.fixedWispUrl ?? getRelayUrl();
		try {
			const ws = this.wsFactory(url);
			ws.binaryType = 'arraybuffer';
			this.ws = ws;
			this.connectedWispUrl = url;
			this.wsOpen = ws.readyState === 1;
			let opened = this.wsOpen;
			// a relay that is down can leave the handshake hanging for the browser's full timeout
			const openTimer =
				!opened && this.fixedWispUrl === null && typeof setTimeout === 'function'
					? setTimeout(() => {
							if (this.ws === ws && !opened) {
								try {
									ws.close();
								} catch {
									// the close handler below runs either way
								}
								ws.onclose?.();
							}
						}, RELAY_PROBE_TIMEOUT_MS)
					: null;

			ws.onopen = () => {
				if (openTimer !== null) clearTimeout(openTimer);
				if (this.ws !== ws || this.closed) return;
				opened = true;
				this.wsOpen = true;
				this.failoverAttempts = 0;
				this.flushPendingWireFrames();
			};

			ws.onmessage = (ev) => {
				if (this.ws !== ws || this.closed) return;
				const data = ev.data;
				if (data instanceof ArrayBuffer) {
					this.handleWispPacket(new Uint8Array(data));
				} else if (ArrayBuffer.isView(data)) {
					this.handleWispPacket(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
				}
			};

			ws.onerror = () => {
				// Handled on close.
			};

			ws.onclose = () => {
				if (openTimer !== null) clearTimeout(openTimer);
				if (this.ws !== ws) return;
				this.ws = null;
				this.wsOpen = false;
				if (this.fixedWispUrl === null && !this.closed) {
					const next = reportRelayFailure(url);
					// never opened: retry queued CONNECTs on the next endpoint instead of failing them
					if (!opened && next !== url && this.failoverAttempts < RELAY_ENDPOINTS.length - 1) {
						this.failoverAttempts++;
						this.ensureWebSocket();
						return;
					}
				}
				this.failoverAttempts = 0;
				this.pendingWireFrames.length = 0;
				this.teardownStreams(true);
			};

			if (this.wsOpen) {
				this.flushPendingWireFrames();
			}
		} catch {
			this.ws = null;
			this.wsOpen = false;
		}
	}

	private teardownStreams(notifyGuestRst: boolean): void {
		if (notifyGuestRst) {
			for (const conn of this.tcpByKey.values()) {
				this.sendTcpSegment(
					conn.remoteIp,
					conn.remotePort,
					conn.guestIp,
					conn.guestPort,
					conn.hostSeq,
					conn.guestSeq,
					TCP_FLAG_RST | TCP_FLAG_ACK,
					null,
					0,
					0,
					false,
					false
				);
			}
		}
		this.tcpByKey.clear();
		this.udpByKey.clear();
		this.streamsById.clear();
	}

	private flushPendingWireFrames(): void {
		if (!this.ws || !this.wsOpen) return;
		while (this.pendingWireFrames.length > 0) {
			const frame = this.pendingWireFrames.shift()!;
			try {
				this.ws.send(frame);
			} catch {
				break;
			}
		}
		for (const stream of this.streamsById.values()) {
			this.flushStreamPending(stream);
		}
	}

	private sendWispConnect(streamId: number, streamType: number, port: number, host: string): void {
		this.ensureWebSocket();
		const hostLen = host.length;
		const pktLen = 8 + hostLen;
		this.wispBuf[0] = WISP_CONNECT;
		this.wispView.setUint32(1, streamId, true);
		this.wispBuf[5] = streamType & 0xFF;
		this.wispView.setUint16(6, port & 0xFFFF, true);
		for (let i = 0; i < hostLen; i++) {
			this.wispBuf[8 + i] = host.charCodeAt(i) & 0x7F;
		}

		if (this.ws && this.wsOpen) {
			this.ws.send(this.wispBuf.subarray(0, pktLen));
		} else if (this.pendingWireFrames.length < MAX_PENDING_WISP_CHUNKS) {
			this.pendingWireFrames.push(this.wispBuf.slice(0, pktLen));
		}
	}

	private sendWispData(stream: TcpConn | UdpFlow, payload: Uint8Array, offset: number, length: number): void {
		if (length <= 0) return;
		this.ensureWebSocket();
		if (this.ws && this.wsOpen && stream.wispCredit > 0 && stream.wispPending.length === 0) {
			const pktLen = 5 + length;
			if (pktLen <= this.wispBuf.length) {
				this.wispBuf[0] = WISP_DATA;
				this.wispView.setUint32(1, stream.streamId, true);
				this.wispBuf.set(payload.subarray(offset, offset + length), 5);
				this.ws.send(this.wispBuf.subarray(0, pktLen));
				stream.wispCredit--;
				return;
			}
		}
		if (stream.wispPending.length < MAX_PENDING_WISP_CHUNKS) {
			stream.wispPending.push(payload.slice(offset, offset + length));
		}
	}

	private flushStreamPending(stream: TcpConn | UdpFlow): void {
		if (!this.ws || !this.wsOpen) return;
		while (stream.wispCredit > 0 && stream.wispPending.length > 0) {
			const chunk = stream.wispPending.shift()!;
			const pktLen = 5 + chunk.length;
			if (pktLen <= this.wispBuf.length) {
				this.wispBuf[0] = WISP_DATA;
				this.wispView.setUint32(1, stream.streamId, true);
				this.wispBuf.set(chunk, 5);
				this.ws.send(this.wispBuf.subarray(0, pktLen));
				stream.wispCredit--;
			}
		}
	}

	private sendWispClose(streamId: number, reason = WISP_CLOSE_VOLUNTARY): void {
		if (!this.ws || !this.wsOpen) return;
		this.wispBuf[0] = WISP_CLOSE;
		this.wispView.setUint32(1, streamId, true);
		this.wispBuf[5] = reason & 0xFF;
		try {
			this.ws.send(this.wispBuf.subarray(0, 6));
		} catch {
			// Ignore send errors on closing socket.
		}
	}

	private handleWispPacket(pkt: Uint8Array): void {
		if (pkt.length < 5) return;
		const type = pkt[0];
		const view = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
		const streamId = view.getUint32(1, true);

		if (type === WISP_CONTINUE) {
			if (pkt.length < 9) return;
			const bufRemaining = view.getUint32(5, true);
			if (streamId === 0) {
				this.initialBufferSize = Math.max(1, bufRemaining);
				return;
			}
			const stream = this.streamsById.get(streamId);
			if (stream) {
				stream.wispCredit = bufRemaining;
				this.flushStreamPending(stream);
			}
			return;
		}

		if (type === WISP_DATA) {
			const stream = this.streamsById.get(streamId);
			if (!stream || pkt.length <= 5) return;
			const payloadOff = 5;
			const payloadLen = pkt.length - 5;

			if (stream.kind === 'tcp') {
				this.deliverTcpPayloadFromWisp(stream, pkt, payloadOff, payloadLen);
			} else {
				this.deliverUdpPayloadFromWisp(stream, pkt, payloadOff, payloadLen);
			}
			return;
		}

		if (type === WISP_CLOSE) {
			const stream = this.streamsById.get(streamId);
			if (!stream) return;
			this.streamsById.delete(streamId);
			if (stream.kind === 'tcp') {
				if (stream.state !== 'CLOSED') {
					const reason = pkt.length >= 6 ? pkt[5] : WISP_CLOSE_VOLUNTARY;
					const flags = reason === WISP_CLOSE_VOLUNTARY ? (TCP_FLAG_FIN | TCP_FLAG_ACK) : (TCP_FLAG_RST | TCP_FLAG_ACK);
					stream.rxCloseFlags = flags;
					this.drainTcpRx(stream);
				} else {
					this.tcpByKey.delete(stream.key);
				}
			} else {
				this.udpByKey.delete(stream.key);
			}
		}
	}

	private deliverTcpPayloadFromWisp(conn: TcpConn, buf: Uint8Array, offset: number, length: number): void {
		if (conn.state === 'CLOSED' || length <= 0) return;
		// Queue payload and pace delivery into the 16 KiB DP8390 RX ring so large web pages
		// never overflow the NIC SRAM or advance hostSeq past dropped segments.
		if (conn.rxQueue.length === 0) {
			// Fast path: try to deliver directly into the ring without allocating when space allows.
			let pos = 0;
			let queuedAny = false;
			while (pos < length) {
				const segLen = Math.min(TCP_MSS, length - pos);
				const isLast = pos + segLen >= length;
				const flags = isLast ? (TCP_FLAG_PSH | TCP_FLAG_ACK) : TCP_FLAG_ACK;
				const ok = this.sendTcpSegment(
					conn.remoteIp,
					conn.remotePort,
					conn.guestIp,
					conn.guestPort,
					conn.hostSeq,
					conn.guestSeq,
					flags,
					buf,
					offset + pos,
					segLen,
					false,
					true
				);
				if (!ok) {
					conn.rxQueue.push(buf.slice(offset + pos, offset + length));
					conn.rxOffset = 0;
					break;
				}
				conn.hostSeq = (conn.hostSeq + segLen) >>> 0;
				pos += segLen;
				queuedAny = true;
			}
			if (queuedAny) {
				this.nic.flushRxIrq();
			}
			return;
		}
		conn.rxQueue.push(buf.slice(offset, offset + length));
		this.drainTcpRx(conn);
	}

	private drainAllTcpRx(): void {
		if (this.closed) return;
		for (const conn of this.tcpByKey.values()) {
			if (conn.rxQueue.length > 0 || conn.rxCloseFlags !== 0) {
				this.drainTcpRx(conn);
			}
		}
	}

	private drainTcpRx(conn: TcpConn): void {
		if (conn.state === 'CLOSED') return;
		let queuedAny = false;
		while (conn.rxQueue.length > 0) {
			const head = conn.rxQueue[0];
			const remaining = head.length - conn.rxOffset;
			if (remaining <= 0) {
				conn.rxQueue.shift();
				conn.rxOffset = 0;
				continue;
			}
			const segLen = Math.min(TCP_MSS, remaining);
			const isLast = conn.rxQueue.length === 1 && conn.rxOffset + segLen >= head.length;
			const flags = isLast ? (TCP_FLAG_PSH | TCP_FLAG_ACK) : TCP_FLAG_ACK;
			const ok = this.sendTcpSegment(
				conn.remoteIp,
				conn.remotePort,
				conn.guestIp,
				conn.guestPort,
				conn.hostSeq,
				conn.guestSeq,
				flags,
				head,
				conn.rxOffset,
				segLen,
				false,
				true
			);
			if (!ok) {
				break;
			}
			conn.hostSeq = (conn.hostSeq + segLen) >>> 0;
			conn.rxOffset += segLen;
			if (conn.rxOffset >= head.length) {
				conn.rxQueue.shift();
				conn.rxOffset = 0;
			}
			queuedAny = true;
		}
		if (queuedAny) {
			this.nic.flushRxIrq();
		}
		if (conn.rxQueue.length === 0 && conn.rxCloseFlags !== 0) {
			const closeFlags = conn.rxCloseFlags;
			const ok = this.sendTcpSegment(
				conn.remoteIp,
				conn.remotePort,
				conn.guestIp,
				conn.guestPort,
				conn.hostSeq,
				conn.guestSeq,
				closeFlags,
				null,
				0,
				0,
				false,
				false
			);
			if (!ok) {
				return;
			}
			conn.rxCloseFlags = 0;
			if (closeFlags & TCP_FLAG_FIN) {
				conn.hostSeq = (conn.hostSeq + 1) >>> 0;
			}
			conn.state = 'CLOSED';
			this.tcpByKey.delete(conn.key);
		}
	}

	private deliverUdpPayloadFromWisp(flow: UdpFlow, buf: Uint8Array, offset: number, length: number): void {
		flow.lastUsedMs = this.now();
		if (flow.isDns && flow.pendingDnsKey) {
			const ttlSec = extractDnsMinTtl(buf, offset, length);
			if (ttlSec > 0) {
				this.putDnsCache(flow.pendingDnsKey, buf.slice(offset, offset + length), ttlSec);
			}
			flow.pendingDnsKey = null;
		}
		this.sendUdpPacket(
			flow.remoteIp,
			flow.remotePort,
			flow.guestIp,
			flow.guestPort,
			buf,
			offset,
			length,
			this.guestMac
		);
	}

	private putDnsCache(key: string, response: Uint8Array, ttlSec: number): void {
		if (this.dnsCache.size >= MAX_DNS_CACHE_ENTRIES) {
			const oldest = this.dnsCache.keys().next().value;
			if (oldest !== undefined) this.dnsCache.delete(oldest);
		}
		this.dnsCache.set(key, {
			response,
			expiresAtMs: this.now() + ttlSec * 1000,
		});
	}

	private getDnsCache(key: string): Uint8Array | null {
		const entry = this.dnsCache.get(key);
		if (!entry) return null;
		if (this.now() >= entry.expiresAtMs) {
			this.dnsCache.delete(key);
			return null;
		}
		return entry.response;
	}

	// Entry point for outbound Ethernet frames transmitted by the guest NIC.
	handleGuestFrame(frame: Uint8Array): void {
		if (frame.length < ETH_HDR_LEN) return;
		// Learn guest MAC from source address.
		for (let i = 0; i < 6; i++) {
			this.guestMac[i] = frame[6 + i];
		}
		const ethType = (frame[12] << 8) | frame[13];
		if (ethType === ETH_TYPE_ARP) {
			this.handleArp(frame);
		} else if (ethType === ETH_TYPE_IPV4) {
			this.handleIpv4(frame);
		}
	}

	private handleArp(frame: Uint8Array): void {
		if (frame.length < ETH_HDR_LEN + 28) return;
		const off = ETH_HDR_LEN;
		const htype = (frame[off] << 8) | frame[off + 1];
		const ptype = (frame[off + 2] << 8) | frame[off + 3];
		const hlen = frame[off + 4];
		const plen = frame[off + 5];
		const oper = (frame[off + 6] << 8) | frame[off + 7];
		if (htype !== 1 || ptype !== ETH_TYPE_IPV4 || hlen !== 6 || plen !== 4 || oper !== 1) {
			return;
		}
		const targetIp =
			((frame[off + 24] << 24) | (frame[off + 25] << 16) | (frame[off + 26] << 8) | frame[off + 27]) >>> 0;
		if (targetIp !== GATEWAY_IP && targetIp !== DNS_IP) {
			return;
		}

		// Build 42-byte Ethernet + ARP reply in preallocated txBuf.
		const out = this.txBuf;
		// Ethernet header
		out.set(frame.subarray(6, 12), 0); // dst = requester MAC
		out.set(GATEWAY_MAC, 6); // src = gateway MAC
		out[12] = 0x08;
		out[13] = 0x06;
		// ARP payload
		out[14] = 0x00; out[15] = 0x01; // HTYPE = Ethernet
		out[16] = 0x08; out[17] = 0x00; // PTYPE = IPv4
		out[18] = 6; out[19] = 4; // HLEN, PLEN
		out[20] = 0x00; out[21] = 0x02; // OPER = Reply
		out.set(GATEWAY_MAC, 22); // SHA
		this.txView.setUint32(28, targetIp, false); // SPA
		out.set(frame.subarray(off + 8, off + 14), 32); // THA
		out.set(frame.subarray(off + 14, off + 18), 38); // TPA

		this.nic.receiveFrame(out.subarray(0, 42));
	}

	private handleIpv4(frame: Uint8Array): void {
		if (frame.length < ETH_HDR_LEN + IP_HDR_LEN) return;
		const ipOff = ETH_HDR_LEN;
		const verIhl = frame[ipOff];
		if ((verIhl >>> 4) !== 4) return;
		const ihl = (verIhl & 0x0F) * 4;
		if (ihl < IP_HDR_LEN || frame.length < ipOff + ihl) return;

		const totalLen = (frame[ipOff + 2] << 8) | frame[ipOff + 3];
		if (totalLen < ihl || ipOff + totalLen > frame.length) return;

		const proto = frame[ipOff + 9];
		const srcIp =
			((frame[ipOff + 12] << 24) | (frame[ipOff + 13] << 16) | (frame[ipOff + 14] << 8) | frame[ipOff + 15]) >>> 0;
		const dstIp =
			((frame[ipOff + 16] << 24) | (frame[ipOff + 17] << 16) | (frame[ipOff + 18] << 8) | frame[ipOff + 19]) >>> 0;
		const l4Off = ipOff + ihl;
		const l4Len = totalLen - ihl;

		if (proto === IP_PROTO_ICMP) {
			this.handleIcmp(frame, srcIp, dstIp, l4Off, l4Len);
		} else if (proto === IP_PROTO_UDP) {
			this.handleUdp(frame, srcIp, dstIp, l4Off, l4Len);
		} else if (proto === IP_PROTO_TCP) {
			this.handleTcp(frame, srcIp, dstIp, l4Off, l4Len);
		}
	}

	private writeEthIpHeader(
		dstMac: Uint8Array,
		srcIp: number,
		dstIp: number,
		proto: number,
		l4Len: number
	): void {
		const out = this.txBuf;
		out.set(dstMac, 0);
		out.set(GATEWAY_MAC, 6);
		out[12] = 0x08;
		out[13] = 0x00;

		const ipOff = ETH_HDR_LEN;
		out[ipOff] = 0x45; // IPv4, IHL=5 (20 bytes)
		out[ipOff + 1] = 0x00; // DSCP/ECN
		this.txView.setUint16(ipOff + 2, IP_HDR_LEN + l4Len, false);
		this.txView.setUint16(ipOff + 4, (this.nextIpId++) & 0xFFFF, false);
		this.txView.setUint16(ipOff + 6, 0x4000, false); // Don't Fragment
		out[ipOff + 8] = 64; // TTL
		out[ipOff + 9] = proto & 0xFF;
		out[ipOff + 10] = 0;
		out[ipOff + 11] = 0;
		this.txView.setUint32(ipOff + 12, srcIp >>> 0, false);
		this.txView.setUint32(ipOff + 16, dstIp >>> 0, false);
		const ipSum = ipv4Checksum(out, ipOff, IP_HDR_LEN);
		this.txView.setUint16(ipOff + 10, ipSum, false);
	}

	private handleIcmp(frame: Uint8Array, srcIp: number, dstIp: number, l4Off: number, l4Len: number): void {
		if (l4Len < 8) return;
		if (dstIp !== GATEWAY_IP && dstIp !== DNS_IP) return;
		const type = frame[l4Off];
		if (type !== 8) return; // Echo Request only

		const maxPayload = this.txBuf.length - (ETH_HDR_LEN + IP_HDR_LEN);
		const copyLen = Math.min(l4Len, maxPayload);
		this.writeEthIpHeader(this.guestMac, dstIp, srcIp, IP_PROTO_ICMP, copyLen);

		const icmpOff = ETH_HDR_LEN + IP_HDR_LEN;
		this.txBuf.set(frame.subarray(l4Off, l4Off + copyLen), icmpOff);
		this.txBuf[icmpOff] = 0; // Echo Reply
		this.txBuf[icmpOff + 1] = 0;
		this.txBuf[icmpOff + 2] = 0;
		this.txBuf[icmpOff + 3] = 0;
		const sum = checksumFinish(checksumAccum(this.txBuf, icmpOff, copyLen, 0));
		this.txView.setUint16(icmpOff + 2, sum, false);

		this.nic.receiveFrame(this.txBuf.subarray(0, icmpOff + copyLen));
	}

	private sendUdpPacket(
		srcIp: number,
		srcPort: number,
		dstIp: number,
		dstPort: number,
		payload: Uint8Array,
		payloadOff: number,
		payloadLen: number,
		dstMac: Uint8Array
	): void {
		const udpLen = UDP_HDR_LEN + payloadLen;
		const totalLen = ETH_HDR_LEN + IP_HDR_LEN + udpLen;
		if (totalLen > this.txBuf.length) return;

		this.writeEthIpHeader(dstMac, srcIp, dstIp, IP_PROTO_UDP, udpLen);
		const udpOff = ETH_HDR_LEN + IP_HDR_LEN;
		this.txView.setUint16(udpOff, srcPort & 0xFFFF, false);
		this.txView.setUint16(udpOff + 2, dstPort & 0xFFFF, false);
		this.txView.setUint16(udpOff + 4, udpLen, false);
		this.txView.setUint16(udpOff + 6, 0, false);
		this.txBuf.set(payload.subarray(payloadOff, payloadOff + payloadLen), udpOff + UDP_HDR_LEN);

		let sum = transportChecksum(this.txBuf, srcIp, dstIp, IP_PROTO_UDP, udpOff, udpLen);
		if (sum === 0) sum = 0xFFFF;
		this.txView.setUint16(udpOff + 6, sum, false);

		this.nic.receiveFrame(this.txBuf.subarray(0, totalLen));
	}

	private handleUdp(frame: Uint8Array, srcIp: number, dstIp: number, l4Off: number, l4Len: number): void {
		if (l4Len < UDP_HDR_LEN) return;
		const srcPort = (frame[l4Off] << 8) | frame[l4Off + 1];
		const dstPort = (frame[l4Off + 2] << 8) | frame[l4Off + 3];
		const udpLen = (frame[l4Off + 4] << 8) | frame[l4Off + 5];
		if (udpLen < UDP_HDR_LEN || udpLen > l4Len) return;
		const dataOff = l4Off + UDP_HDR_LEN;
		const dataLen = udpLen - UDP_HDR_LEN;

		if (dstPort === 67) {
			this.handleDhcp(frame, dataOff, dataLen);
			return;
		}

		if (dstPort === 53) {
			this.handleDns(frame, srcIp, srcPort, dstIp, dataOff, dataLen);
			return;
		}

		// General UDP flow over Wisp UDP stream (streamType = 2)
		this.forwardUdpOverWisp(frame, srcIp, srcPort, dstIp, dstPort, formatIpv4(dstIp), dataOff, dataLen, false, null);
	}

	private handleDhcp(frame: Uint8Array, off: number, len: number): void {
		if (len < 240) return;
		if (frame[off] !== 1) return; // BOOTREQUEST
		// Verify DHCP magic cookie 99.130.83.99
		if (frame[off + 236] !== 99 || frame[off + 237] !== 130 || frame[off + 238] !== 83 || frame[off + 239] !== 99) {
			return;
		}

		let msgType = 0;
		let p = off + 240;
		const end = off + len;
		while (p < end) {
			const opt = frame[p++];
			if (opt === 0) continue;
			if (opt === 255) break;
			if (p >= end) break;
			const optLen = frame[p++];
			if (p + optLen > end) break;
			if (opt === 53 && optLen >= 1) {
				msgType = frame[p];
			}
			p += optLen;
		}

		let replyType = 0;
		if (msgType === 1) replyType = 2; // DISCOVER -> OFFER
		else if (msgType === 3) replyType = 5; // REQUEST -> ACK
		else return;

		// Build DHCP reply directly in txBuf after Eth+IP+UDP headers.
		const udpOff = ETH_HDR_LEN + IP_HDR_LEN;
		const dhcpOff = udpOff + UDP_HDR_LEN;
		const dhcpFixedLen = 240;
		const optsLen = 3 + 6 + 6 + 6 + 6 + 6 + 1; // 34 bytes
		const dhcpLen = dhcpFixedLen + optsLen;

		this.txBuf.fill(0, dhcpOff, dhcpOff + dhcpLen);
		this.txBuf[dhcpOff] = 2; // BOOTREPLY
		this.txBuf[dhcpOff + 1] = 1; // Ethernet
		this.txBuf[dhcpOff + 2] = 6; // HLEN
		this.txBuf[dhcpOff + 3] = 0; // HOPS
		// Copy XID (4 bytes)
		this.txBuf.set(frame.subarray(off + 4, off + 8), dhcpOff + 4);
		// Copy flags (2 bytes)
		this.txBuf.set(frame.subarray(off + 10, off + 12), dhcpOff + 10);
		// YIADDR = 10.0.2.15, SIADDR = 10.0.2.2
		this.txView.setUint32(dhcpOff + 16, GUEST_IP, false);
		this.txView.setUint32(dhcpOff + 20, GATEWAY_IP, false);
		// CHADDR (client MAC)
		this.txBuf.set(frame.subarray(off + 28, off + 34), dhcpOff + 28);
		// Magic cookie
		this.txBuf[dhcpOff + 236] = 99;
		this.txBuf[dhcpOff + 237] = 130;
		this.txBuf[dhcpOff + 238] = 83;
		this.txBuf[dhcpOff + 239] = 99;

		let o = dhcpOff + 240;
		// Option 53: DHCP Message Type
		this.txBuf[o++] = 53; this.txBuf[o++] = 1; this.txBuf[o++] = replyType;
		// Option 54: Server Identifier (10.0.2.2)
		this.txBuf[o++] = 54; this.txBuf[o++] = 4; this.txView.setUint32(o, GATEWAY_IP, false); o += 4;
		// Option 51: Lease Time (86400s)
		this.txBuf[o++] = 51; this.txBuf[o++] = 4; this.txView.setUint32(o, 86400, false); o += 4;
		// Option 1: Subnet Mask (255.255.255.0)
		this.txBuf[o++] = 1; this.txBuf[o++] = 4; this.txView.setUint32(o, SUBNET_MASK, false); o += 4;
		// Option 3: Router (10.0.2.2)
		this.txBuf[o++] = 3; this.txBuf[o++] = 4; this.txView.setUint32(o, GATEWAY_IP, false); o += 4;
		// Option 6: DNS Server (10.0.2.3)
		this.txBuf[o++] = 6; this.txBuf[o++] = 4; this.txView.setUint32(o, DNS_IP, false); o += 4;
		// Option 255: End
		this.txBuf[o++] = 255;

		const udpLen = UDP_HDR_LEN + dhcpLen;
		const totalLen = ETH_HDR_LEN + IP_HDR_LEN + udpLen;
		this.writeEthIpHeader(BROADCAST_MAC, GATEWAY_IP, 0xFFFFFFFF, IP_PROTO_UDP, udpLen);
		this.txView.setUint16(udpOff, 67, false);
		this.txView.setUint16(udpOff + 2, 68, false);
		this.txView.setUint16(udpOff + 4, udpLen, false);
		this.txView.setUint16(udpOff + 6, 0, false);
		let sum = transportChecksum(this.txBuf, GATEWAY_IP, 0xFFFFFFFF, IP_PROTO_UDP, udpOff, udpLen);
		if (sum === 0) sum = 0xFFFF;
		this.txView.setUint16(udpOff + 6, sum, false);

		this.nic.receiveFrame(this.txBuf.subarray(0, totalLen));
	}

	private handleDns(
		frame: Uint8Array,
		srcIp: number,
		srcPort: number,
		dstIp: number,
		dataOff: number,
		dataLen: number
	): void {
		if (dataLen < 12) return;
		const q = parseDnsQuestion(frame, dataOff, dataLen);
		let cacheKey: string | null = null;
		if (q && q.qclass === 1 && (q.qtype === 1 || q.qtype === 28 || q.qtype === 5)) {
			cacheKey = `${q.name}:${q.qtype}`;
			const cached = this.getDnsCache(cacheKey);
			if (cached && cached.length >= 12) {
				// Fast local DNS cache hit: patch 2-byte txid and deliver immediately (<0.1ms).
				const udpOff = ETH_HDR_LEN + IP_HDR_LEN;
				const payloadOff = udpOff + UDP_HDR_LEN;
				const udpLen = UDP_HDR_LEN + cached.length;
				const totalLen = ETH_HDR_LEN + IP_HDR_LEN + udpLen;
				if (totalLen <= this.txBuf.length) {
					this.writeEthIpHeader(this.guestMac, dstIp, srcIp, IP_PROTO_UDP, udpLen);
					this.txView.setUint16(udpOff, 53, false);
					this.txView.setUint16(udpOff + 2, srcPort & 0xFFFF, false);
					this.txView.setUint16(udpOff + 4, udpLen, false);
					this.txView.setUint16(udpOff + 6, 0, false);
					this.txBuf.set(cached, payloadOff);
					this.txBuf[payloadOff] = frame[dataOff];
					this.txBuf[payloadOff + 1] = frame[dataOff + 1];
					let sum = transportChecksum(this.txBuf, dstIp, srcIp, IP_PROTO_UDP, udpOff, udpLen);
					if (sum === 0) sum = 0xFFFF;
					this.txView.setUint16(udpOff + 6, sum, false);
					this.nic.receiveFrame(this.txBuf.subarray(0, totalLen));
					return;
				}
			}
		}

		const upstreamHost = dstIp === DNS_IP || dstIp === GATEWAY_IP ? UPSTREAM_DNS_IP_STR : formatIpv4(dstIp);
		this.forwardUdpOverWisp(frame, srcIp, srcPort, dstIp, 53, upstreamHost, dataOff, dataLen, true, cacheKey);
	}

	private forwardUdpOverWisp(
		frame: Uint8Array,
		srcIp: number,
		srcPort: number,
		dstIp: number,
		dstPort: number,
		upstreamHost: string,
		dataOff: number,
		dataLen: number,
		isDns: boolean,
		dnsCacheKey: string | null
	): void {
		const key = `${srcPort}:${dstIp}:${dstPort}`;
		let flow = this.udpByKey.get(key);
		if (!flow) {
			if (this.udpByKey.size >= MAX_UDP_FLOWS) {
				this.evictOldestUdpFlow();
			}
			const streamId = this.nextStreamId++;
			flow = {
				kind: 'udp',
				key,
				streamId,
				guestIp: srcIp,
				guestPort: srcPort,
				remoteIp: dstIp,
				remotePort: dstPort,
				isDns,
				pendingDnsKey: dnsCacheKey,
				wispCredit: this.initialBufferSize,
				wispPending: [],
				lastUsedMs: this.now(),
			};
			this.udpByKey.set(key, flow);
			this.streamsById.set(streamId, flow);
			this.sendWispConnect(streamId, WISP_STREAM_UDP, dstPort, upstreamHost);
		} else {
			flow.guestIp = srcIp;
			flow.lastUsedMs = this.now();
			if (isDns && dnsCacheKey) {
				flow.pendingDnsKey = dnsCacheKey;
			}
		}
		this.sendWispData(flow, frame, dataOff, dataLen);
	}

	private evictOldestUdpFlow(): void {
		let oldest: UdpFlow | null = null;
		for (const flow of this.udpByKey.values()) {
			if (!oldest || flow.lastUsedMs < oldest.lastUsedMs) {
				oldest = flow;
			}
		}
		if (oldest) {
			this.udpByKey.delete(oldest.key);
			this.streamsById.delete(oldest.streamId);
			this.sendWispClose(oldest.streamId);
		}
	}

	private handleTcp(frame: Uint8Array, srcIp: number, dstIp: number, l4Off: number, l4Len: number): void {
		if (l4Len < TCP_HDR_LEN) return;
		const srcPort = (frame[l4Off] << 8) | frame[l4Off + 1];
		const dstPort = (frame[l4Off + 2] << 8) | frame[l4Off + 3];
		const seq =
			((frame[l4Off + 4] << 24) | (frame[l4Off + 5] << 16) | (frame[l4Off + 6] << 8) | frame[l4Off + 7]) >>> 0;
		const dataOffset = ((frame[l4Off + 12] >>> 4) & 0x0F) * 4;
		if (dataOffset < TCP_HDR_LEN || dataOffset > l4Len) return;
		const flags = frame[l4Off + 13];
		const payloadOff = l4Off + dataOffset;
		const payloadLen = l4Len - dataOffset;
		const key = `${srcPort}:${dstIp}:${dstPort}`;

		if ((flags & TCP_FLAG_RST) !== 0) {
			const existing = this.tcpByKey.get(key);
			if (existing) {
				this.tcpByKey.delete(key);
				const hadWisp = this.streamsById.delete(existing.streamId);
				existing.state = 'CLOSED';
				if (hadWisp) {
					this.sendWispClose(existing.streamId);
				}
			}
			return;
		}

		if ((flags & TCP_FLAG_SYN) !== 0 && (flags & TCP_FLAG_ACK) === 0) {
			const old = this.tcpByKey.get(key);
			if (old) {
				this.tcpByKey.delete(key);
				this.streamsById.delete(old.streamId);
				this.sendWispClose(old.streamId);
			}
			const streamId = this.nextStreamId++;
			const initHostSeq = (0x10000000 + streamId * 0x10000) >>> 0;
			const isLocalProxy = dstIp === GATEWAY_IP && dstPort === HTTP_PROXY_PORT;
			const conn: TcpConn = {
				kind: 'tcp',
				key,
				streamId,
				guestIp: srcIp,
				guestPort: srcPort,
				remoteIp: dstIp,
				remotePort: dstPort,
				guestSeq: (seq + 1) >>> 0,
				hostSeq: initHostSeq,
				state: 'SYN_RCVD',
				wispCredit: this.initialBufferSize,
				wispPending: [],
				rxQueue: [],
				rxOffset: 0,
				rxCloseFlags: 0,
				...(isLocalProxy
					? {
							proxy: {
								mode: 'reading',
								chunks: [],
								bufferedBytes: 0,
								headerEnd: -1,
								contentLength: 0,
								method: '',
								target: '',
								headers: {},
							},
						}
					: {}),
			};
			this.tcpByKey.set(key, conn);
			if (!isLocalProxy) {
				this.streamsById.set(streamId, conn);
				this.sendWispConnect(streamId, WISP_STREAM_TCP, dstPort, formatIpv4(dstIp));
			}
			this.sendTcpSegment(
				dstIp,
				dstPort,
				srcIp,
				srcPort,
				conn.hostSeq,
				conn.guestSeq,
				TCP_FLAG_SYN | TCP_FLAG_ACK,
				null,
				0,
				0,
				true,
				false
			);
			conn.hostSeq = (conn.hostSeq + 1) >>> 0;
			return;
		}

		const conn = this.tcpByKey.get(key);
		if (!conn) {
			if ((flags & TCP_FLAG_ACK) !== 0) {
				const ackNum =
					((frame[l4Off + 8] << 24) | (frame[l4Off + 9] << 16) | (frame[l4Off + 10] << 8) | frame[l4Off + 11]) >>> 0;
				this.sendTcpSegment(
					dstIp,
					dstPort,
					srcIp,
					srcPort,
					ackNum,
					(seq + payloadLen) >>> 0,
					TCP_FLAG_RST,
					null,
					0,
					0,
					false,
					false
				);
			}
			return;
		}

		if (conn.state === 'SYN_RCVD' && (flags & TCP_FLAG_ACK) !== 0) {
			conn.state = 'ESTABLISHED';
		}

		if ((flags & TCP_FLAG_ACK) !== 0 && (conn.rxQueue.length > 0 || conn.rxCloseFlags !== 0)) {
			this.drainTcpRx(conn);
		}

		let needAck = false;
		if (payloadLen > 0) {
			const seqDiff = (seq - conn.guestSeq) | 0;
			if (seqDiff === 0) {
				conn.guestSeq = (conn.guestSeq + payloadLen) >>> 0;
				if (conn.proxy && conn.proxy.mode !== 'tunnel') {
					this.handleHttpProxyPayload(conn, frame, payloadOff, payloadLen);
				} else {
					this.sendWispData(conn, frame, payloadOff, payloadLen);
				}
				needAck = true;
			} else if (seqDiff < 0) {
				// Retransmitted or partially overlapping segment
				const overlap = -seqDiff;
				if (overlap < payloadLen) {
					const freshLen = payloadLen - overlap;
					conn.guestSeq = (conn.guestSeq + freshLen) >>> 0;
					if (conn.proxy && conn.proxy.mode !== 'tunnel') {
						this.handleHttpProxyPayload(conn, frame, payloadOff + overlap, freshLen);
					} else {
						this.sendWispData(conn, frame, payloadOff + overlap, freshLen);
					}
				}
				needAck = true;
			} else {
				// Out-of-order segment: re-ACK expected seq so guest retransmits cleanly
				needAck = true;
			}
		}

		if ((flags & TCP_FLAG_FIN) !== 0) {
			conn.guestSeq = (conn.guestSeq + 1) >>> 0;
			this.sendTcpSegment(
				conn.remoteIp,
				conn.remotePort,
				conn.guestIp,
				conn.guestPort,
				conn.hostSeq,
				conn.guestSeq,
				TCP_FLAG_FIN | TCP_FLAG_ACK,
				null,
				0,
				0,
				false,
				false
			);
			conn.hostSeq = (conn.hostSeq + 1) >>> 0;
			conn.state = 'CLOSED';
			this.tcpByKey.delete(key);
			const hadWisp = this.streamsById.delete(conn.streamId);
			if (hadWisp) {
				this.sendWispClose(conn.streamId);
			}
			return;
		}

		if (needAck && conn.state !== 'CLOSED') {
			this.sendTcpSegment(
				conn.remoteIp,
				conn.remotePort,
				conn.guestIp,
				conn.guestPort,
				conn.hostSeq,
				conn.guestSeq,
				TCP_FLAG_ACK,
				null,
				0,
				0,
				false,
				false
			);
		}
	}

	private handleHttpProxyPayload(conn: TcpConn, frame: Uint8Array, payloadOff: number, payloadLen: number): void {
		const proxy = conn.proxy;
		if (!proxy || proxy.mode !== 'reading') return;
		if (proxy.bufferedBytes + payloadLen > MAX_PROXY_REQUEST_BYTES) {
			this.sendHttpProxyError(conn, 413, 'Payload Too Large', 'Request exceeded 2 MiB proxy limit.');
			return;
		}
		proxy.chunks.push(frame.slice(payloadOff, payloadOff + payloadLen));
		proxy.bufferedBytes += payloadLen;

		const combined = concatChunks(proxy.chunks, proxy.bufferedBytes);
		if (proxy.headerEnd < 0) {
			const end = findHeaderEnd(combined);
			if (end < 0) return;
			proxy.headerEnd = end;
			const headerText = textDecoder.decode(combined.subarray(0, end - 4));
			const lines = headerText.split('\r\n');
			const reqLine = (lines[0] ?? '').trim();
			const match = /^([A-Z]+)\s+(\S+)\s+HTTP\/1\.[01]$/i.exec(reqLine);
			if (!match) {
				this.sendHttpProxyError(conn, 400, 'Bad Request', 'Malformed HTTP proxy request line.');
				return;
			}
			proxy.method = match[1].toUpperCase();
			proxy.target = match[2];
			proxy.headers = {};
			for (let i = 1; i < lines.length; i++) {
				const colon = lines[i].indexOf(':');
				if (colon > 0) {
					const name = lines[i].slice(0, colon).trim().toLowerCase();
					const val = lines[i].slice(colon + 1).trim();
					proxy.headers[name] = val;
				}
			}
			const clRaw = proxy.headers['content-length'];
			proxy.contentLength = clRaw ? Math.max(0, Number.parseInt(clRaw, 10) || 0) : 0;
		}

		// Handle CONNECT host:port tunnel immediately once headers are received.
		if (proxy.method === 'CONNECT') {
			const hp = proxy.target.trim();
			const lastColon = hp.lastIndexOf(':');
			const host = lastColon > 0 ? hp.slice(0, lastColon) : hp;
			const port = lastColon > 0 ? Number.parseInt(hp.slice(lastColon + 1), 10) || 443 : 443;
			if (!host) {
				this.sendHttpProxyError(conn, 400, 'Bad Request', 'Missing target host for CONNECT.');
				return;
			}
			proxy.mode = 'tunnel';
			proxy.chunks.length = 0;
			proxy.bufferedBytes = 0;
			this.streamsById.set(conn.streamId, conn);
			this.sendWispConnect(conn.streamId, WISP_STREAM_TCP, port, host);
			const established = textEncoder.encode(
				'HTTP/1.1 200 Connection Established\r\nProxy-Agent: vibeDOS-WispProxy/1.0\r\n\r\n'
			);
			this.deliverTcpPayloadFromWisp(conn, established, 0, established.length);
			if (combined.length > proxy.headerEnd) {
				this.sendWispData(conn, combined, proxy.headerEnd, combined.length - proxy.headerEnd);
			}
			return;
		}

		const bodyAvailable = combined.length - proxy.headerEnd;
		if (bodyAvailable < proxy.contentLength) {
			return;
		}

		proxy.mode = 'fetching';
		const body =
			proxy.contentLength > 0
				? combined.slice(proxy.headerEnd, proxy.headerEnd + proxy.contentLength)
				: undefined;
		proxy.chunks.length = 0;
		proxy.bufferedBytes = 0;

		let resolvedUrl = proxy.target;
		if (!/^https?:\/\//i.test(resolvedUrl)) {
			const host = proxy.headers['host'] || '10.0.2.2:8080';
			const path = resolvedUrl.startsWith('/') ? resolvedUrl : '/' + resolvedUrl;
			resolvedUrl = `http://${host}${path}`;
		}

		// Built-in local status / launchpad page at http://10.0.2.2:8080/ or http://vibeos.local/
		try {
			const parsed = new URL(resolvedUrl);
			const h = parsed.hostname.toLowerCase();
			if (h === '10.0.2.2' || h === 'vibeos.local' || h === 'proxy.vibeos' || h === 'proxy') {
				const htmlBytes = textEncoder.encode(buildProxyLandingHtml(this.wispUrl));
				this.sendHttpProxyResponse(conn, {
					status: 200,
					statusText: 'OK',
					headers: { 'content-type': 'text/html; charset=iso-8859-1' },
					body: htmlBytes,
				});
				return;
			}
		} catch {
			this.sendHttpProxyError(conn, 400, 'Bad Request', 'Invalid target URL.');
			return;
		}

		const fetchWithTlsUpgrade = async (): Promise<ProxyHttpResponse> => {
			if (/^http:\/\//i.test(resolvedUrl)) {
				const upgradedUrl = 'https://' + resolvedUrl.slice(7);
				try {
					return await this.httpFetcher({
						method: proxy.method,
						url: upgradedUrl,
						headers: proxy.headers,
						body,
					});
				} catch {
					return await this.httpFetcher({
						method: proxy.method,
						url: resolvedUrl,
						headers: proxy.headers,
						body,
					});
				}
			}
			return await this.httpFetcher({
				method: proxy.method,
				url: resolvedUrl,
				headers: proxy.headers,
				body,
			});
		};

		void fetchWithTlsUpgrade()
			.then((resp) => {
				if (this.closed || conn.state === 'CLOSED') return;
				this.sendHttpProxyResponse(conn, resp);
			})
			.catch((err) => {
				if (this.closed || conn.state === 'CLOSED') return;
				const msg = err instanceof Error ? err.message : String(err);
				this.sendHttpProxyError(conn, 502, 'Bad Gateway', `Wisp TLS proxy fetch failed: ${msg}`);
			});
	}

	private sendHttpProxyResponse(conn: TcpConn, resp: ProxyHttpResponse): void {
		if (conn.state === 'CLOSED') return;
		const status = resp.status || 200;
		const statusText = resp.statusText || 'OK';
		const lines: string[] = [`HTTP/1.1 ${status} ${statusText}`];
		let hasContentType = false;
		for (const [rawKey, rawVal] of Object.entries(resp.headers)) {
			const key = rawKey.toLowerCase();
			if (HOP_BY_HOP_HEADERS.has(key)) continue;
			if (key === 'content-type') hasContentType = true;
			let val = rawVal;
			// Rewrite https:// redirects to http:// so 16-bit browsers follow them through 10.0.2.2:8080.
			if (key === 'location' && /^https:\/\//i.test(val)) {
				val = 'http://' + val.slice(8);
			}
			lines.push(`${rawKey}: ${val}`);
		}
		if (!hasContentType) {
			lines.push('Content-Type: application/octet-stream');
		}
		lines.push(`Content-Length: ${resp.body.length}`);
		lines.push('Connection: close');
		lines.push('X-VibeDOS-Proxy: Wisp-TLS-Offload');
		lines.push('', '');

		const headerBytes = textEncoder.encode(lines.join('\r\n'));
		const full = new Uint8Array(headerBytes.length + resp.body.length);
		full.set(headerBytes, 0);
		if (resp.body.length > 0) {
			full.set(resp.body, headerBytes.length);
		}
		this.deliverTcpPayloadFromWisp(conn, full, 0, full.length);
		conn.rxCloseFlags = TCP_FLAG_FIN | TCP_FLAG_ACK;
		this.drainTcpRx(conn);
	}

	private sendHttpProxyError(conn: TcpConn, status: number, statusText: string, detail: string): void {
		const html = `<html><head><title>${status} ${statusText}</title></head><body><h1>${status} ${statusText}</h1><p>${detail}</p></body></html>`;
		this.sendHttpProxyResponse(conn, {
			status,
			statusText,
			headers: { 'content-type': 'text/html; charset=iso-8859-1' },
			body: textEncoder.encode(html),
		});
	}

	private sendTcpSegment(
		srcIp: number,
		srcPort: number,
		dstIp: number,
		dstPort: number,
		seq: number,
		ack: number,
		flags: number,
		payload: Uint8Array | null,
		payloadOff: number,
		payloadLen: number,
		includeMss: boolean,
		deferIrq: boolean
	): boolean {
		const tcpHdrLen = includeMss ? TCP_HDR_LEN + 4 : TCP_HDR_LEN;
		const tcpTotalLen = tcpHdrLen + payloadLen;
		const frameLen = ETH_HDR_LEN + IP_HDR_LEN + tcpTotalLen;
		if (frameLen > this.txBuf.length) return false;

		this.writeEthIpHeader(this.guestMac, srcIp, dstIp, IP_PROTO_TCP, tcpTotalLen);
		const tcpOff = ETH_HDR_LEN + IP_HDR_LEN;
		this.txView.setUint16(tcpOff, srcPort & 0xFFFF, false);
		this.txView.setUint16(tcpOff + 2, dstPort & 0xFFFF, false);
		this.txView.setUint32(tcpOff + 4, seq >>> 0, false);
		this.txView.setUint32(tcpOff + 8, ack >>> 0, false);
		this.txBuf[tcpOff + 12] = (tcpHdrLen >>> 2) << 4;
		this.txBuf[tcpOff + 13] = flags & 0xFF;
		this.txView.setUint16(tcpOff + 14, TCP_WINDOW, false);
		this.txView.setUint16(tcpOff + 16, 0, false); // checksum placeholder
		this.txView.setUint16(tcpOff + 18, 0, false); // urgent pointer

		if (includeMss) {
			this.txBuf[tcpOff + 20] = 0x02; // MSS option kind
			this.txBuf[tcpOff + 21] = 0x04; // MSS option length
			this.txView.setUint16(tcpOff + 22, TCP_MSS, false);
		}

		if (payload && payloadLen > 0) {
			this.txBuf.set(payload.subarray(payloadOff, payloadOff + payloadLen), tcpOff + tcpHdrLen);
		}

		const sum = transportChecksum(this.txBuf, srcIp, dstIp, IP_PROTO_TCP, tcpOff, tcpTotalLen);
		this.txView.setUint16(tcpOff + 16, sum, false);

		return this.nic.receiveFrame(this.txBuf.subarray(0, frameLen), deferIrq);
	}
}
