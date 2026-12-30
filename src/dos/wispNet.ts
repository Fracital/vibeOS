// Zero-overhead in-worker Wisp v1 TCP/UDP/DHCP/ARP/ICMP/DNS network stack for vibeDOS.
// Attaches directly to the guest NIC (NE2000 or 82540EM, guestNic.ts) inside the worker thread with zero main-thread hops,
// preallocated scratch buffers, unrolled 16-bit checksums, in-memory TTL DNS caching,
// Wisp CONTINUE flow-control credit tracking, and coalesced RX interrupt delivery.

import {
	EXT_CREDIT,
	EXT_STREAM_LIMIT,
	EXT_UDP,
	EXT_UPLOAD_CREDIT,
	EXT_VLAN,
	VLAN_ANNOUNCE,
	VLAN_FLAG_UDP,
	VLAN_JOIN,
	VLAN_LEAVE,
	VLAN_LISTEN,
	VLAN_RENAME,
	VLAN_UNLISTEN,
	VLAN_WITHDRAW,
	WISP_INFO,
	WISP_V2_MAJOR,
	WISP_V2_PROTOCOL,
	buildCredit,
	buildInfo,
	buildVlan,
	le32,
	loadVlanClientKey,
	parseCreditLimit,
	parseInfo,
	parseVlan,
	vipFrom,
	vlanAnnounceBody,
	vlanJoinBody,
	vlanPortBody,
	vlanRenameBody,
	vlanWithdrawBody,
	type VlanEvent,
} from './wispV2';
import type { GuestNic } from './guestNic';
import { fetchForGuest } from './retroProxy';
import {
	getRelayUrl,
	isKnownRelay,
	isRelayAvailable,
	PRIMARY_RELAY,
	RELAY_ENDPOINTS,
	RELAY_PROBE_TIMEOUT_MS,
	reportRelayFailure,
} from '../dom/relayEndpoints';
import { emptyVlanState, publishVlanState } from '../dom/networkState';

export const DEFAULT_WISP_URL = PRIMARY_RELAY;

export const GUEST_IP = 0x0A00020F; // 10.0.2.15
export const GATEWAY_IP = 0x0A000202; // 10.0.2.2
export const DNS_IP = 0x0A000203; // 10.0.2.3
export const WISP_VLAN_CHANNEL_NAME = 'vibeos-wisp-vlan';
export const HTTP_PROXY_PORT = 8080; // 10.0.2.2:8080 HTTP/1.1 TLS-offloading proxy
export const SUBNET_MASK = 0xFFFFFF00; // 255.255.255.0
export const UPSTREAM_DNS_IP_STR = '1.1.1.1';
// Synthetic DNS answers come from 198.18.0.0/15 (the benchmarking range, never routed on the
// internet) so the stack can map an address back to the name the guest looked up.
export const SYNTHETIC_IP_BASE = 0xC6120000; // 198.18.0.0
const SYNTHETIC_IP_MASK = 0xFFFE0000;
const SYNTHETIC_IP_COUNT = 0x20000;
const SYNTHETIC_DNS_TTL_SEC = 600;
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
// Retransmission timeouts are wall clock while the guest runs in an emulator that can stall
// for hundreds of milliseconds, so the floor is generous.
const TCP_RTO_MIN_MS = 200;
const TCP_RTO_MAX_MS = 8000;
const TCP_LINGER_MS = 60_000;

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
const MAX_PENDING_WISP_CHUNKS = 2048;
// guest bytes a TCP stream may queue past the relay's CONTINUE credit. The queue used to stop at
// MAX_PENDING_WISP_CHUNKS and drop what the guest had already been ACKed for; now nothing is
// dropped and the advertised window closes only over the last 64 KiB before this limit
const WISP_TCP_BACKLOG_LIMIT = 16 * 1024 * 1024;
const MAX_DNS_CACHE_ENTRIES = 2048;
const MAX_DNS_TTL_SEC = 300;
const MAX_UDP_FLOWS = 512;

export interface WebSocketLike {
	binaryType: string;
	readonly readyState: number;
	onopen: ((ev?: unknown) => void) | null;
	onmessage: ((ev: { data: unknown }) => void) | null;
	onerror: ((ev?: unknown) => void) | null;
	onclose: ((ev?: unknown) => void) | null;
	send(data: Uint8Array | ArrayBuffer): void;
	close(code?: number, reason?: string): void;
	// the subprotocol the relay picked; 'wisp-v2' starts the v2 INFO handshake
	readonly protocol?: string;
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
	// final URL after host-side redirects, when the fetcher reports it
	url?: string;
}

// cumulative counters; callers take two samples to get rates
export interface WispNetStats {
	framesFromGuest: number;
	framesToGuest: number;
	bytesFromGuest: number;
	bytesToGuest: number;
	bytesToRelay: number;
	bytesFromRelay: number;
	tcpActive: number;
	udpActive: number;
	connectsTotal: number;
	// CONNECT to the relay's first DATA on a guest TCP stream, smoothed (ms); 0 until one answers
	relayLatencyMs: number;
	framesDroppedRxFull: number;
}

export interface WispNetworkStackOptions {
	wispUrl?: string;
	webSocketFactory?: (url: string, protocols?: string[]) => WebSocketLike;
	httpFetcher?: (req: ProxyHttpRequest) => Promise<ProxyHttpResponse>;
	now?: () => number;
	// Route guest TCP port 80 to the built-in proxy so browsers need no proxy setting (default on).
	interceptHttp?: boolean;
	// Answer A queries locally with synthetic addresses mapped back to hostnames, so TCP and
	// UDP go to the relay by name and no relay UDP or direct-IP support is needed (default on).
	syntheticDns?: boolean;
	// offer Wisp v2 ('wisp-v2' subprotocol); a relay that does not pick it gets v1 (default on)
	wispV2?: boolean;
	// Per-guest private IPv4 address on 10.0.2.0/24 (default 10.0.2.15).
	guestIp?: number;
	// Optional explicit 6-byte guest MAC address (defaults to nic.mac).
	guestMac?: Uint8Array;
	// Optional friendly hostname advertised as <name>.wisp on the local BroadcastChannel VLAN.
	guestName?: string;
	// When false, the guest is dismantled: does not join the VLAN or route frames (default true).
	vlanEnabled?: boolean;
	// virtual LAN (holyWisp 0xE6) on a v2 relay that offers it; false keeps the bridge off it.
	// The bridge joins ROOM ('' is the lobby) as NAME once the handshake is done.
	vlan?: false | { room?: string; name?: string; clientKey?: Uint8Array };
	onVlanEvent?: (ev: VlanEvent) => void;
}

interface LocalVlanPeer {
	id: string;
	name: string;
	ip: number;
	mac: Uint8Array;
}

type LocalVlanMessage =
	| { type: 'join' | 'announce'; id: string; name: string; ip: number; mac: Uint8Array | ArrayLike<number> }
	| { type: 'leave'; id: string }
	| { type: 'frame'; fromId: string; dstIp: number; dstMac: Uint8Array | ArrayLike<number>; data: Uint8Array | ArrayLike<number> };

let nextLocalVlanPeerSeq = 1;

function normalizeVlanPeerName(raw: string): string {
	const cleaned = raw
		.trim()
		.toLowerCase()
		.replace(/\.(?:wisp|local)$/i, '')
		.replace(/[^a-z0-9-]+/g, '-')
		.replace(/-+/g, '-')
		.replace(/^-|-$/g, '');
	return cleaned || 'guest';
}

function toUint8Array(data: Uint8Array | ArrayLike<number>): Uint8Array {
	return data instanceof Uint8Array ? data : Uint8Array.from(data);
}

function macEquals(a: Uint8Array, aOff: number, b: Uint8Array, bOff = 0): boolean {
	return (
		a[aOff] === b[bOff] &&
		a[aOff + 1] === b[bOff + 1] &&
		a[aOff + 2] === b[bOff + 2] &&
		a[aOff + 3] === b[bOff + 3] &&
		a[aOff + 4] === b[bOff + 4] &&
		a[aOff + 5] === b[bOff + 5]
	);
}

function isBroadcastMac(buf: Uint8Array, off = 0): boolean {
	return (
		buf[off] === 0xFF &&
		buf[off + 1] === 0xFF &&
		buf[off + 2] === 0xFF &&
		buf[off + 3] === 0xFF &&
		buf[off + 4] === 0xFF &&
		buf[off + 5] === 0xFF
	);
}

export interface VlanMember {
	memberId: number;
	vip: number;
	playerId: Uint8Array;
	name: string;
}

export interface VlanService {
	memberId: number;
	serviceId: number;
	proto: number;
	port: number;
	name: string;
	txt: Uint8Array;
}

export interface VlanState {
	active: boolean;
	prefix: number;
	prefixLen: number;
	udp: boolean;
	joined: boolean;
	synced: boolean;
	vip: number;
	memberId: number;
	playerId: Uint8Array | null;
	membersMax: number;
	roomFlags: number;
	ownerMemberId: number;
	members: Map<number, VlanMember>;
	services: Map<string, VlanService>;
	lastRefused: { op: number; reason: number } | null;
}

// bytes the relay may send a stream ahead of what the guest has acknowledged (0xE2)
const STREAM_CREDIT_WINDOW = 1024 * 1024;

interface HttpProxyState {
	mode: 'reading' | 'fetching' | 'tunnel';
	chunks: Uint8Array[];
	bufferedBytes: number;
	headerEnd: number;
	contentLength: number;
	method: string;
	target: string;
	headers: Record<string, string>;
	// host name the guest connected to when port 80 was intercepted
	interceptHost: string | null;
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
	hostSeq: number; // Next sequence number we will send to guest (SND.NXT)
	// SYN_SENT: a vLAN ACCEPT, where the bridge opens the connection toward a guest listener
	state: 'SYN_SENT' | 'SYN_RCVD' | 'ESTABLISHED' | 'CLOSED';
	// 0xE4 upload credit: bytes sent on the stream and the relay's limit; 0xE2: bytes the guest
	// acknowledged and the limit granted to the relay
	upSent?: number;
	upLimit?: number;
	rxDelivered?: number;
	rxGranted?: number;
	synRetries?: number;
	wispCredit: number;
	wispPending: Uint8Array[];
	wispPendingBytes?: number;
	connectAtMs?: number;
	answered?: boolean;
	// Host to guest send buffer: every byte from sndUna on, kept until the guest ACKs it so
	// lost segments can be resent and the guest's receive window is never overrun.
	sndUna: number;
	sndBuf: Uint8Array[];
	sndBufBytes: number;
	sndSent: number; // bytes of sndBuf already transmitted (SND.NXT - SND.UNA, minus FIN)
	sndWnd: number;
	mss: number;
	queuedAnyData: boolean;
	finQueued: boolean;
	finSent: boolean;
	guestFin: boolean;
	dupAcks: number;
	rtoMs: number;
	rtoTimer: ReturnType<typeof setTimeout> | null;
	closedAtMs: number;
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
	// opened to a broadcast or multicast address on the vLAN: every DATA starts src_vip(4) src_port(2)
	broadcast?: boolean;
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

const HTTP_STATUS_TEXT: Record<number, string> = {
	200: 'OK',
	201: 'Created',
	204: 'No Content',
	206: 'Partial Content',
	301: 'Moved Permanently',
	302: 'Found',
	303: 'See Other',
	304: 'Not Modified',
	307: 'Temporary Redirect',
	308: 'Permanent Redirect',
	400: 'Bad Request',
	401: 'Unauthorized',
	403: 'Forbidden',
	404: 'Not Found',
	405: 'Method Not Allowed',
	413: 'Payload Too Large',
	429: 'Too Many Requests',
	500: 'Internal Server Error',
	502: 'Bad Gateway',
	503: 'Service Unavailable',
	504: 'Gateway Timeout',
};

function defaultStatusText(status: number): string {
	return HTTP_STATUS_TEXT[status] ?? 'OK';
}

function rewriteRedirectLocation(val: string): string {
	let rewritten = val;
	if (/^https:\/\//i.test(val)) rewritten = 'http://' + val.slice(8);
	else if (val.startsWith('//')) rewritten = 'http:' + val;
	else if (!/^http:\/\//i.test(val)) return val;
	try {
		const u = new URL(rewritten);
		// Strip explicit :443 after downgrading scheme to http:// so port-80 interception catches the redirect.
		if (u.port === '443') {
			u.port = '';
			return u.href;
		}
	} catch {
		// Keep the scheme-rewritten string when URL parsing fails.
	}
	return rewritten;
}

// Decodes RFC 9112 chunked transfer encoding if the body is genuinely chunk-framed.
// Returns the original body unchanged when framing is invalid (for example, when a fetcher
// already de-chunked the stream but left the Transfer-Encoding header intact).
function decodeChunkedBody(body: Uint8Array): Uint8Array {
	const chunks: Uint8Array[] = [];
	let total = 0;
	let pos = 0;
	while (pos < body.length) {
		let lineEnd = -1;
		for (let i = pos; i + 1 < body.length; i++) {
			if (body[i] === 13 && body[i + 1] === 10) {
				lineEnd = i;
				break;
			}
		}
		if (lineEnd < 0) return body;
		const sizeText = textDecoder.decode(body.subarray(pos, lineEnd)).split(';', 1)[0].trim();
		if (!/^[0-9a-fA-F]+$/.test(sizeText)) return body;
		const chunkSize = Number.parseInt(sizeText, 16);
		if (!Number.isSafeInteger(chunkSize) || chunkSize < 0) return body;
		pos = lineEnd + 2;
		if (chunkSize === 0) {
			if (pos + 2 <= body.length && body[pos] === 13 && body[pos + 1] === 10) {
				return pos + 2 === body.length ? concatChunks(chunks, total) : body;
			}
			const trailerEnd = findHeaderEnd(body.subarray(pos));
			if (trailerEnd >= 0 && pos + trailerEnd === body.length) {
				return concatChunks(chunks, total);
			}
			return body;
		}
		if (pos + chunkSize + 2 > body.length) return body;
		if (body[pos + chunkSize] !== 13 || body[pos + chunkSize + 1] !== 10) return body;
		chunks.push(body.subarray(pos, pos + chunkSize));
		total += chunkSize;
		pos += chunkSize + 2;
	}
	return body;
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
			statusText: resp.statusText || defaultStatusText(resp.status),
			headers: respHeaders,
			body,
			...(resp.url ? { url: resp.url } : {}),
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
	readonly nic: GuestNic;
	// a custom relay URL sticks; the public endpoints fail over through src/dom/relayEndpoints.ts
	private readonly fixedWispUrl: string | null;
	private connectedWispUrl: string | null = null;
	private failoverAttempts = 0;

	private readonly wsFactory: (url: string, protocols?: string[]) => WebSocketLike;
	private readonly offerV2: boolean;
	private readonly vlanOptions: false | { room?: string; name?: string; clientKey?: Uint8Array };
	private readonly onVlanEvent: ((ev: VlanEvent) => void) | null;
	// per relay connection: v2 picked, handshake finished, and what the INFOs negotiated
	private v2 = false;
	private creditWindow = 0;
	private uploadWindow = 0;
	private readonly vlan: VlanState = {
		active: false, prefix: 0, prefixLen: 0, udp: false, joined: false, synced: false, vip: 0, memberId: 0,
		playerId: null, membersMax: 0, roomFlags: 0, ownerMemberId: 0, members: new Map(), services: new Map(), lastRefused: null,
	};
	private readonly httpFetcher: (req: ProxyHttpRequest) => Promise<ProxyHttpResponse>;
	private readonly now: () => number;

	// Single preallocated scratch buffers (zero per-packet heap allocations)
	private readonly txBuf = new Uint8Array(2048);
	private readonly txView = new DataView(this.txBuf.buffer);
	private readonly wispBuf = new Uint8Array(2048);
	private readonly wispView = new DataView(this.wispBuf.buffer);
	private readonly guestMac = new Uint8Array(6);
	private readonly guestIp: number;
	private readonly guestName: string;
	private readonly vlanEnabled: boolean;
	private readonly peerId: string;
	private readonly peersById = new Map<string, LocalVlanPeer>();
	private peerChannel: BroadcastChannel | null = null;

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
	private readonly interceptHttp: boolean;
	private readonly syntheticDns: boolean;
	private readonly syntheticIpByName = new Map<string, number>();
	private readonly syntheticNameByIp = new Map<number, string>();
	private nextSyntheticIndex = 1;

	constructor(nic: GuestNic, options?: WispNetworkStackOptions) {
		this.nic = nic;
		const requested = options?.wispUrl || null;
		this.fixedWispUrl = requested && !isKnownRelay(requested) ? requested : null;
		this.now = options?.now ?? (() => Date.now());
		this.wsFactory =
			options?.webSocketFactory ??
			((url: string, protocols?: string[]) => new WebSocket(url, protocols) as unknown as WebSocketLike);
		this.offerV2 = options?.wispV2 ?? true;
		this.vlanOptions = options?.vlan ?? {};
		this.onVlanEvent = options?.onVlanEvent ?? null;
		this.httpFetcher = options?.httpFetcher ?? defaultProxyHttpFetcher;
		this.interceptHttp = options?.interceptHttp ?? true;
		this.syntheticDns = options?.syntheticDns ?? true;
		this.guestIp = (options?.guestIp ?? GUEST_IP) >>> 0;
		this.vlanEnabled = options?.vlanEnabled ?? true;
		const rawName = options?.guestName ?? (this.vlanOptions !== false ? this.vlanOptions.name : undefined) ?? 'vibeos';
		this.guestName = normalizeVlanPeerName(rawName);
		this.peerId = `vlan-${nextLocalVlanPeerSeq++}-${Math.random().toString(36).slice(2, 10)}`;
		if (options?.guestMac && options.guestMac.length === 6) {
			this.guestMac.set(options.guestMac);
		} else {
			this.guestMac.set(nic.mac);
		}
		if (this.vlanEnabled) {
			nic.onTxFrame = (frame) => this.handleGuestFrame(frame);
			nic.onRxRingFreed = () => this.drainAllTcpRx();
			this.openPeerChannel();
		}
	}

	getGuestIp(): number {
		return this.guestIp;
	}

	getGuestName(): string {
		return this.guestName;
	}

	getLocalVlanPeers(): Array<{ id: string; name: string; ip: number; mac: Uint8Array }> {
		return [...this.peersById.values()].map((p) => ({ id: p.id, name: p.name, ip: p.ip, mac: p.mac.slice() }));
	}

	private openPeerChannel(): void {
		if (!this.vlanEnabled || typeof BroadcastChannel === 'undefined') return;
		try {
			const ch = new BroadcastChannel(WISP_VLAN_CHANNEL_NAME);
			// Node (tests, tooling) would otherwise stay alive on the open channel.
			(ch as unknown as { unref?: () => void }).unref?.();
			ch.onmessage = (ev: MessageEvent<unknown>) => this.handlePeerMessage(ev.data);
			this.peerChannel = ch;
			ch.postMessage({
				type: 'join',
				id: this.peerId,
				name: this.guestName,
				ip: this.guestIp,
				mac: this.guestMac.slice(),
			} satisfies LocalVlanMessage);
		} catch {
			this.peerChannel = null;
		}
	}

	private closePeerChannel(): void {
		const ch = this.peerChannel;
		this.peerChannel = null;
		if (ch) {
			try {
				ch.postMessage({ type: 'leave', id: this.peerId } satisfies LocalVlanMessage);
			} catch {
				// Ignore postMessage errors while tearing down the channel.
			}
			try {
				ch.onmessage = null;
				ch.close();
			} catch {
				// Ignore close errors during teardown.
			}
		}
		this.peersById.clear();
	}

	private handlePeerMessage(raw: unknown): void {
		if (this.closed || !this.vlanEnabled || !raw || typeof raw !== 'object') return;
		const msg = raw as Partial<LocalVlanMessage>;
		if (msg.type === 'join' || msg.type === 'announce') {
			if (!msg.id || msg.id === this.peerId || typeof msg.ip !== 'number' || !msg.mac) return;
			const mac = toUint8Array(msg.mac);
			if (mac.length !== 6) return;
			const name = normalizeVlanPeerName(typeof msg.name === 'string' ? msg.name : 'guest');
			this.peersById.set(msg.id, { id: msg.id, name, ip: msg.ip >>> 0, mac: mac.slice() });
			if (msg.type === 'join' && this.peerChannel) {
				try {
					this.peerChannel.postMessage({
						type: 'announce',
						id: this.peerId,
						name: this.guestName,
						ip: this.guestIp,
						mac: this.guestMac.slice(),
					} satisfies LocalVlanMessage);
				} catch {
					// Ignore channel errors during peer announce.
				}
			}
			return;
		}
		if (msg.type === 'leave') {
			if (msg.id && msg.id !== this.peerId) {
				this.peersById.delete(msg.id);
			}
			return;
		}
		if (msg.type === 'frame') {
			if (!msg.fromId || msg.fromId === this.peerId || !msg.data) return;
			const data = toUint8Array(msg.data);
			if (data.length < ETH_HDR_LEN) return;
			const dstIp = typeof msg.dstIp === 'number' ? msg.dstIp >>> 0 : 0;
			const dstMac = msg.dstMac ? toUint8Array(msg.dstMac) : data.subarray(0, 6);
			const forMe =
				isBroadcastMac(dstMac, 0) ||
				dstIp === this.guestIp ||
				macEquals(dstMac, 0, this.guestMac, 0);
			if (!forMe) return;
			this.toGuest(data);
		}
	}

	private findPeerByIp(ip: number): LocalVlanPeer | null {
		const target = ip >>> 0;
		for (const peer of this.peersById.values()) {
			if (peer.ip === target) return peer;
		}
		return null;
	}

	private findPeerByName(name: string): LocalVlanPeer | null {
		const target = normalizeVlanPeerName(name);
		for (const peer of this.peersById.values()) {
			if (peer.name === target) return peer;
		}
		return null;
	}

	private resolveLocalDnsIp(name: string): number | null {
		const lower = name.toLowerCase();
		if (lower === 'host' || lower === 'host.wisp' || lower === 'host.local' || lower === 'gateway.wisp') {
			return GATEWAY_IP;
		}
		// Windows NCSI (Vista, 7, 8.1, 10, 11) expects this exact address to confirm DNS works.
		if (lower === 'dns.msftncsi.com') {
			return 0x836BFFFF; // 131.107.255.255
		}
		if (lower.endsWith('.wisp')) {
			const label = lower.slice(0, -5);
			if (!label) return null;
			if (label === this.guestName) return this.guestIp;
			const peer = this.findPeerByName(label);
			return peer ? peer.ip : null;
		}
		if (lower && !lower.includes('.')) {
			const peer = this.findPeerByName(lower);
			return peer ? peer.ip : null;
		}
		return null;
	}

	private isLocalBroadcastIp(ip: number): boolean {
		const subnetBroadcast = ((this.guestIp & SUBNET_MASK) | ~SUBNET_MASK) >>> 0;
		return ip === 0xFFFFFFFF || ip === subnetBroadcast || (ip >>> 28) === 0xE;
	}

	private switchFrameToPeers(frame: Uint8Array, dstIp: number): void {
		if (!this.peerChannel || this.closed || !this.vlanEnabled) return;
		try {
			this.peerChannel.postMessage({
				type: 'frame',
				fromId: this.peerId,
				dstIp: dstIp >>> 0,
				dstMac: frame.slice(0, 6),
				data: frame.slice(),
			} satisfies LocalVlanMessage);
		} catch {
			// Ignore BroadcastChannel postMessage failures.
		}
	}

	get wispUrl(): string {
		return this.fixedWispUrl ?? this.connectedWispUrl ?? getRelayUrl();
	}

	private readonly st: WispNetStats = {
		framesFromGuest: 0, framesToGuest: 0, bytesFromGuest: 0, bytesToGuest: 0, bytesToRelay: 0,
		bytesFromRelay: 0, tcpActive: 0, udpActive: 0, connectsTotal: 0, relayLatencyMs: 0, framesDroppedRxFull: 0,
	};

	getStats(): WispNetStats {
		return { ...this.st, tcpActive: this.tcpByKey.size, udpActive: this.udpByKey.size };
	}

	private toGuest(frame: Uint8Array, deferIrq = false): boolean {
		const ok = this.nic.receiveFrame(frame, deferIrq);
		if (ok) {
			this.st.framesToGuest++;
			this.st.bytesToGuest += frame.length;
		} else {
			this.st.framesDroppedRxFull++;
		}
		return ok;
	}

	// the full window unless the relay has stopped draining this stream for a few MiB
	private guestRxWindow(guestPort: number, remoteIp: number, remotePort: number): number {
		const conn = this.tcpByKey.get(`${guestPort}:${remoteIp}:${remotePort}`);
		const backlog = conn?.wispPendingBytes ?? 0;
		return Math.max(0, Math.min(TCP_WINDOW, WISP_TCP_BACKLOG_LIMIT - backlog));
	}

	get dnsCacheSize(): number {
		return this.dnsCache.size;
	}

	clearDnsCache(): void {
		this.dnsCache.clear();
	}

	// Returns the host name behind a synthetic DNS address, or null for any other address.
	syntheticHostForIp(ip: number): string | null {
		return this.syntheticNameByIp.get(ip >>> 0) ?? null;
	}

	private syntheticIpFor(name: string): number {
		const known = this.syntheticIpByName.get(name);
		if (known !== undefined) return known;
		const index = this.nextSyntheticIndex;
		this.nextSyntheticIndex = index + 1 >= SYNTHETIC_IP_COUNT - 1 ? 1 : index + 1;
		const ip = (SYNTHETIC_IP_BASE + index) >>> 0;
		const previous = this.syntheticNameByIp.get(ip);
		if (previous !== undefined) this.syntheticIpByName.delete(previous);
		this.syntheticIpByName.set(name, ip);
		this.syntheticNameByIp.set(ip, name);
		return ip;
	}

	private isSyntheticIp(ip: number): boolean {
		return ((ip & SYNTHETIC_IP_MASK) >>> 0) === SYNTHETIC_IP_BASE;
	}

	// Relay target for a guest destination: the looked-up name for synthetic addresses.
	private relayHostFor(ip: number): string | null {
		if (this.isSyntheticIp(ip)) return this.syntheticNameByIp.get(ip >>> 0) ?? null;
		return formatIpv4(ip);
	}

	dismantle(): void {
		this.close();
	}

	close(): void {
		this.closed = true;
		this.closePeerChannel();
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

	private resetSessionState(): void {
		this.v2 = false;
		this.creditWindow = 0;
		this.uploadWindow = 0;
		const v = this.vlan;
		v.active = false;
		v.joined = false;
		v.synced = false;
		v.vip = 0;
		v.memberId = 0;
		v.members.clear();
		v.services.clear();
	}

	getVlanState(): VlanState {
		return this.vlan;
	}

	private isVlanIp(ip: number): boolean {
		if (!this.vlan.active || this.vlan.prefixLen <= 0) return false;
		const mask = this.vlan.prefixLen >= 32 ? 0xFFFFFFFF : (~((1 << (32 - this.vlan.prefixLen)) - 1)) >>> 0;
		return ((ip & mask) >>> 0) === ((this.vlan.prefix & mask) >>> 0);
	}

	// stream 0 control packets (INFO reply, VLAN ops) wait with the CONNECTs until v2 is ready
	private sendControl(pkt: Uint8Array): void {
		this.ensureWebSocket();
		if (this.ws && this.wsOpen) {
			try {
				this.ws.send(pkt);
			} catch {
				// onclose tears the streams down
			}
		} else if (this.pendingWireFrames.length < MAX_PENDING_WISP_CHUNKS) {
			this.pendingWireFrames.push(pkt);
		}
	}

	// the server's INFO: name back UDP, the stream limit, both byte credits, and the vLAN when all
	// three it depends on are there
	private onServerInfo(pkt: Uint8Array): void {
		const info = parseInfo(pkt);
		const ws = this.ws;
		if (!info || !ws) return;
		if (info.major !== WISP_V2_MAJOR) {
			try {
				ws.close();
			} catch {
				// onclose fails the streams
			}
			return;
		}
		const exts: Array<readonly [number, Uint8Array]> = [];
		const empty = new Uint8Array(0);
		if (info.exts.has(EXT_UDP)) exts.push([EXT_UDP, empty]);
		if (info.exts.has(EXT_STREAM_LIMIT)) exts.push([EXT_STREAM_LIMIT, empty]);
		if (info.exts.has(EXT_CREDIT)) {
			this.creditWindow = STREAM_CREDIT_WINDOW;
			exts.push([EXT_CREDIT, le32(STREAM_CREDIT_WINDOW)]);
		}
		const up = info.exts.get(EXT_UPLOAD_CREDIT);
		if (up && up.length >= 4) {
			const window = new DataView(up.buffer, up.byteOffset, up.byteLength).getUint32(0, true);
			if (window > 0) {
				this.uploadWindow = window;
				exts.push([EXT_UPLOAD_CREDIT, empty]);
			}
		}
		const vl = info.exts.get(EXT_VLAN);
		if (vl && vl.length >= 7 && vl[0] >= 1 && this.vlanOptions !== false && this.creditWindow > 0 && this.uploadWindow > 0) {
			const flags = vl[1] & VLAN_FLAG_UDP;
			exts.push([EXT_VLAN, new Uint8Array([1, flags])]);
			this.vlan.active = true;
			this.vlan.udp = flags !== 0;
			this.vlan.prefix = vipFrom(vl, 2);
			this.vlan.prefixLen = vl[6];
		}
		try {
			ws.send(buildInfo(exts));
		} catch {
			// onclose fails the streams
		}
	}

	// the stream-0 CONTINUE after our INFO ends the v2 handshake
	private onV2Ready(): void {
		this.wsOpen = true;
		const opts = this.vlanOptions;
		if (this.vlan.active && opts !== false) {
			this.vlanJoin(opts.room ?? '', opts.name ?? 'vibeOS', opts.clientKey ?? loadVlanClientKey(), true);
		}
		this.flushPendingWireFrames();
	}

	vlanJoin(room: string, name: string, clientKey: Uint8Array = loadVlanClientKey(), first = false): void {
		const pkt = buildVlan(0, VLAN_JOIN, vlanJoinBody(room, name, clientKey));
		// the JOIN goes ahead of CONNECTs queued during the handshake, so ones to vIPs find a room
		if (first && this.ws) {
			try {
				this.ws.send(pkt);
			} catch {
				// onclose fails the streams
			}
			return;
		}
		this.sendControl(pkt);
	}

	vlanLeave(): void {
		this.sendControl(buildVlan(0, VLAN_LEAVE));
	}

	vlanListen(proto: number, port: number): void {
		this.sendControl(buildVlan(0, VLAN_LISTEN, vlanPortBody(proto, port)));
	}

	vlanUnlisten(proto: number, port: number): void {
		this.sendControl(buildVlan(0, VLAN_UNLISTEN, vlanPortBody(proto, port)));
	}

	vlanAnnounce(serviceId: number, proto: number, port: number, name: string, txt: Uint8Array = new Uint8Array(0)): void {
		this.sendControl(buildVlan(0, VLAN_ANNOUNCE, vlanAnnounceBody(serviceId, proto, port, name, txt)));
	}

	vlanWithdraw(serviceId: number): void {
		this.sendControl(buildVlan(0, VLAN_WITHDRAW, vlanWithdrawBody(serviceId)));
	}

	vlanRename(name: string): void {
		this.sendControl(buildVlan(0, VLAN_RENAME, vlanRenameBody(name)));
	}

	private onVlanPacket(pkt: Uint8Array): void {
		const ev = parseVlan(pkt);
		if (!ev) return;
		const v = this.vlan;
		switch (ev.op) {
			case 'assign':
				v.joined = true;
				v.synced = false;
				v.vip = ev.vip;
				v.memberId = ev.memberId;
				v.playerId = ev.playerId;
				v.membersMax = ev.membersMax;
				v.members.clear();
				v.services.clear();
				break;
			case 'refused':
				v.lastRefused = { op: ev.refusedOp, reason: ev.reason };
				break;
			case 'peer':
				// a RENAME sends this member its own PEER too; members holds the others
				if (ev.memberId === v.memberId) break;
				if (ev.joined) v.members.set(ev.memberId, { memberId: ev.memberId, vip: ev.vip, playerId: ev.playerId, name: ev.name });
				else v.members.delete(ev.memberId);
				break;
			case 'service': {
				const key = `${ev.memberId}:${ev.serviceId}`;
				if (ev.added) v.services.set(key, { memberId: ev.memberId, serviceId: ev.serviceId, proto: ev.proto, port: ev.port, name: ev.name, txt: ev.txt });
				else v.services.delete(key);
				break;
			}
			case 'synced':
				v.synced = true;
				break;
			case 'room':
				v.roomFlags = ev.flags;
				v.ownerMemberId = ev.ownerMemberId;
				break;
			case 'left':
				v.joined = false;
				v.synced = false;
				v.members.clear();
				v.services.clear();
				break;
			case 'accept':
				this.onVlanAccept(ev);
				break;
		}
		this.onVlanEvent?.(ev);
		if (ev.op !== 'accept') this.publishVlan();
	}

	// the guest's vLAN membership as the 'vm' adapter in src/dom/networkState.ts, so ipconfig and
	// ifconfig in the page can show it while the page itself has not joined
	private publishVlan(): void {
		const v = this.vlan;
		const hex = (b: Uint8Array | null): string => (b ? [...b].map((x) => x.toString(16).padStart(2, '0')).join('') : '');
		const opts = this.vlanOptions === false ? {} : this.vlanOptions;
		publishVlanState('vm', {
			...emptyVlanState('vm'),
			state: v.joined ? 'joined' : v.lastRefused ? 'refused' : 'left',
			relayUrl: this.connectedWispUrl ?? '',
			room: opts.room ?? '',
			name: opts.name ?? 'vibeOS',
			vip: v.vip,
			prefix: v.prefix,
			prefixLen: v.prefixLen,
			memberId: v.memberId,
			playerId: hex(v.playerId),
			membersMax: v.membersMax,
			ownerMemberId: v.ownerMemberId,
			roomFlags: v.roomFlags,
			members: [...v.members.values()].map((m) => ({ memberId: m.memberId, vip: m.vip, name: m.name, playerId: hex(m.playerId) })),
		});
	}

	// a room member connected to a port this guest listens on: the bridge opens that connection
	// toward the guest, from the member's vIP and port
	private onVlanAccept(ev: Extract<VlanEvent, { op: 'accept' }>): void {
		if (ev.proto === WISP_STREAM_UDP) {
			const key = `${ev.dstPort}:${ev.srcVip}:${ev.srcPort}`;
			const flow: UdpFlow = {
				kind: 'udp', key, streamId: ev.streamId, guestIp: this.guestIp, guestPort: ev.dstPort, remoteIp: ev.srcVip,
				remotePort: ev.srcPort, isDns: false, pendingDnsKey: null, wispCredit: this.initialBufferSize,
				wispPending: [], lastUsedMs: this.now(),
			};
			this.udpByKey.set(key, flow);
			this.streamsById.set(ev.streamId, flow);
			return;
		}
		const key = `${ev.dstPort}:${ev.srcVip}:${ev.srcPort}`;
		const old = this.tcpByKey.get(key);
		if (old) this.destroyTcp(old);
		const iss = (0x20000000 + (ev.streamId & 0xFFFF) * 0x10000) >>> 0;
		const conn: TcpConn = {
			kind: 'tcp', key, streamId: ev.streamId, guestIp: this.guestIp, guestPort: ev.dstPort, remoteIp: ev.srcVip,
			remotePort: ev.srcPort, guestSeq: 0, hostSeq: (iss + 1) >>> 0, state: 'SYN_SENT',
			wispCredit: this.initialBufferSize, wispPending: [], sndUna: (iss + 1) >>> 0, sndBuf: [], sndBufBytes: 0,
			sndSent: 0, sndWnd: 0, mss: TCP_MSS, queuedAnyData: false, finQueued: false, finSent: false, guestFin: false,
			dupAcks: 0, rtoMs: TCP_RTO_MIN_MS, rtoTimer: null, closedAtMs: 0, synRetries: 0,
		};
		this.tcpByKey.set(key, conn);
		this.streamsById.set(ev.streamId, conn);
		this.st.connectsTotal++;
		this.sendGuestSyn(conn);
	}

	private sendGuestSyn(conn: TcpConn): void {
		if (conn.state !== 'SYN_SENT' || this.closed) return;
		this.sendTcpSegment(
			conn.remoteIp, conn.remotePort, conn.guestIp, conn.guestPort, (conn.sndUna - 1) >>> 0, 0,
			TCP_FLAG_SYN, null, 0, 0, true, false
		);
		if (typeof setTimeout !== 'function') return;
		// a guest with nothing on the port answers RST; one that says nothing gets three tries
		setTimeout(() => {
			if (conn.state !== 'SYN_SENT' || this.tcpByKey.get(conn.key) !== conn) return;
			conn.synRetries = (conn.synRetries ?? 0) + 1;
			if (conn.synRetries > 3) {
				this.destroyTcp(conn);
				return;
			}
			this.sendGuestSyn(conn);
		}, 1000 << (conn.synRetries ?? 0));
	}

	// 0xE4: may this stream send another DATA now
	private canSendData(stream: TcpConn | UdpFlow): boolean {
		if (stream.kind === 'udp') return this.v2 || stream.wispCredit > 0;
		if (this.uploadWindow > 0) return (stream.upSent ?? 0) < (stream.upLimit ?? this.uploadWindow);
		return stream.wispCredit > 0;
	}

	private chargeData(stream: TcpConn | UdpFlow, length: number): void {
		if (stream.kind === 'tcp' && this.uploadWindow > 0) stream.upSent = (stream.upSent ?? 0) + length;
		else if (!(stream.kind === 'udp' && this.v2)) stream.wispCredit--;
	}

	// 0xE2: let the relay run STREAM_CREDIT_WINDOW ahead of what the guest has acknowledged
	private grantStreamCredit(conn: TcpConn, delivered: number): void {
		if (this.creditWindow <= 0 || delivered <= 0) return;
		conn.rxDelivered = (conn.rxDelivered ?? 0) + delivered;
		const granted = conn.rxGranted ?? this.creditWindow;
		const limit = conn.rxDelivered + this.creditWindow;
		if (limit - granted < this.creditWindow / 2 || !this.streamsById.has(conn.streamId)) return;
		conn.rxGranted = limit;
		this.sendControl(buildCredit(EXT_CREDIT, conn.streamId, limit));
	}

	private ensureWebSocket(): void {
		if (this.closed) return;
		if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) {
			return;
		}
		if (this.fixedWispUrl === null && !isRelayAvailable()) {
			this.failoverAttempts = 0;
			this.pendingWireFrames.length = 0;
			this.teardownStreams(true);
			return;
		}
		const url = this.fixedWispUrl ?? getRelayUrl();
		try {
			const ws = this.offerV2 ? this.wsFactory(url, [WISP_V2_PROTOCOL]) : this.wsFactory(url);
			ws.binaryType = 'arraybuffer';
			this.ws = ws;
			this.connectedWispUrl = url;
			this.resetSessionState();
			// wsOpen means streams may go out: at once on v1, after the INFO exchange on v2
			let opened = ws.readyState === 1;
			this.v2 = opened && ws.protocol === WISP_V2_PROTOCOL;
			this.wsOpen = opened && !this.v2;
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
				this.failoverAttempts = 0;
				this.v2 = ws.protocol === WISP_V2_PROTOCOL;
				if (this.v2) return; // the server's INFO comes first
				this.wsOpen = true;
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
					// never opened: retry queued CONNECTs on the next endpoint while the circuit breaker is closed
					if (
						!opened &&
						isRelayAvailable() &&
						next !== url &&
						this.failoverAttempts < RELAY_ENDPOINTS.length - 1
					) {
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
		for (const conn of this.tcpByKey.values()) {
			if (conn.rtoTimer !== null) {
				clearTimeout(conn.rtoTimer);
				conn.rtoTimer = null;
			}
		}
		if (notifyGuestRst) {
			for (const conn of this.tcpByKey.values()) {
				// connections answered by the in-worker proxy do not depend on the relay
				if (conn.proxy && conn.proxy.mode !== 'tunnel') continue;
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
		if (notifyGuestRst) {
			for (const [key, conn] of this.tcpByKey) {
				if (!conn.proxy || conn.proxy.mode === 'tunnel') {
					conn.state = 'CLOSED';
					this.tcpByKey.delete(key);
				}
			}
		} else {
			this.tcpByKey.clear();
		}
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
		this.st.bytesToRelay += length;
		if (this.ws && this.wsOpen && this.canSendData(stream) && stream.wispPending.length === 0) {
			const pktLen = 5 + length;
			if (pktLen <= this.wispBuf.length) {
				this.wispBuf[0] = WISP_DATA;
				this.wispView.setUint32(1, stream.streamId, true);
				this.wispBuf.set(payload.subarray(offset, offset + length), 5);
				this.ws.send(this.wispBuf.subarray(0, pktLen));
				this.chargeData(stream, length);
				return;
			}
		}
		if (stream.kind === 'tcp') {
			// the guest already has its ACK for these bytes, so they must reach the relay
			stream.wispPending.push(payload.slice(offset, offset + length));
			stream.wispPendingBytes = (stream.wispPendingBytes ?? 0) + length;
		} else if (stream.wispPending.length < MAX_PENDING_WISP_CHUNKS) {
			stream.wispPending.push(payload.slice(offset, offset + length));
		}
	}

	private flushStreamPending(stream: TcpConn | UdpFlow): void {
		if (!this.ws || !this.wsOpen) return;
		const wasClosed = stream.kind === 'tcp' && this.guestRxWindow(stream.guestPort, stream.remoteIp, stream.remotePort) < TCP_MSS;
		while (this.canSendData(stream) && stream.wispPending.length > 0) {
			const chunk = stream.wispPending.shift()!;
			if (stream.kind === 'tcp') stream.wispPendingBytes = Math.max(0, (stream.wispPendingBytes ?? 0) - chunk.length);
			const pktLen = 5 + chunk.length;
			if (pktLen <= this.wispBuf.length) {
				this.wispBuf[0] = WISP_DATA;
				this.wispView.setUint32(1, stream.streamId, true);
				this.wispBuf.set(chunk, 5);
				this.ws.send(this.wispBuf.subarray(0, pktLen));
				this.chargeData(stream, chunk.length);
			}
		}
		// a guest that saw a closed window waits for a window update before it sends again
		if (wasClosed && stream.kind === 'tcp' && stream.state !== 'CLOSED' &&
			this.guestRxWindow(stream.guestPort, stream.remoteIp, stream.remotePort) >= TCP_MSS) {
			this.sendTcpAck(stream);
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

		if (type === WISP_INFO) {
			if (streamId === 0 && this.v2 && !this.wsOpen) this.onServerInfo(pkt);
			return;
		}

		if (type === EXT_VLAN) {
			if (this.vlan.active) this.onVlanPacket(pkt);
			return;
		}

		if (type === EXT_UPLOAD_CREDIT) {
			const stream = this.streamsById.get(streamId);
			const limit = parseCreditLimit(pkt);
			if (!stream || stream.kind !== 'tcp' || limit === null || this.uploadWindow <= 0) return;
			if (limit > (stream.upLimit ?? this.uploadWindow)) {
				stream.upLimit = limit;
				this.flushStreamPending(stream);
			}
			return;
		}

		if (type === WISP_CONTINUE) {
			if (pkt.length < 9) return;
			const bufRemaining = view.getUint32(5, true);
			if (streamId === 0) {
				this.initialBufferSize = Math.max(1, bufRemaining);
				if (this.v2 && !this.wsOpen) this.onV2Ready();
				return;
			}
			const stream = this.streamsById.get(streamId);
			// with upload credit a stream's CONTINUE is only the open confirmation
			if (stream && !(stream.kind === 'tcp' && this.uploadWindow > 0)) {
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
			this.st.bytesFromRelay += payloadLen;

			if (stream.kind === 'tcp') {
				if (!stream.answered && stream.connectAtMs !== undefined) {
					stream.answered = true;
					const ms = Math.max(0, this.now() - stream.connectAtMs);
					this.st.relayLatencyMs = this.st.relayLatencyMs === 0 ? ms : this.st.relayLatencyMs * 0.8 + ms * 0.2;
				}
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
					this.closeTcpToGuest(stream, reason !== WISP_CLOSE_VOLUNTARY);
				} else {
					this.tcpByKey.delete(stream.key);
				}
			} else {
				this.udpByKey.delete(stream.key);
			}
		}
	}

	private deliverTcpPayloadFromWisp(conn: TcpConn, buf: Uint8Array, offset: number, length: number): void {
		this.queueTcpToGuest(conn, buf, offset, length);
	}

	private queueTcpToGuest(conn: TcpConn, buf: Uint8Array, offset: number, length: number): void {
		if (conn.state === 'CLOSED' || conn.finQueued || length <= 0) return;
		conn.sndBuf.push(buf.slice(offset, offset + length));
		conn.sndBufBytes += length;
		conn.queuedAnyData = true;
		this.pumpTcp(conn);
	}

	// Ends the host to guest direction once queued data is out. A relay refusal before any data
	// becomes RST so the guest reports "connection refused" instead of an empty page.
	private closeTcpToGuest(conn: TcpConn, reset: boolean): void {
		if (conn.state === 'CLOSED' || conn.finQueued) return;
		if (reset && !conn.queuedAnyData) {
			this.sendTcpSegment(
				conn.remoteIp, conn.remotePort, conn.guestIp, conn.guestPort,
				conn.hostSeq, conn.guestSeq, TCP_FLAG_RST | TCP_FLAG_ACK, null, 0, 0, false, false
			);
			this.destroyTcp(conn);
			return;
		}
		conn.finQueued = true;
		this.pumpTcp(conn);
	}

	private destroyTcp(conn: TcpConn): void {
		conn.state = 'CLOSED';
		if (conn.rtoTimer !== null) {
			clearTimeout(conn.rtoTimer);
			conn.rtoTimer = null;
		}
		conn.sndBuf.length = 0;
		conn.sndBufBytes = 0;
		if (this.tcpByKey.get(conn.key) === conn) this.tcpByKey.delete(conn.key);
		if (this.streamsById.get(conn.streamId) === conn) {
			this.streamsById.delete(conn.streamId);
			this.sendWispClose(conn.streamId);
		}
	}

	private readSndBuf(conn: TcpConn, offset: number, length: number): Uint8Array {
		let idx = 0;
		let off = offset;
		while (idx < conn.sndBuf.length && off >= conn.sndBuf[idx].length) {
			off -= conn.sndBuf[idx].length;
			idx++;
		}
		const head = conn.sndBuf[idx];
		if (head && off + length <= head.length) return head.subarray(off, off + length);
		const out = new Uint8Array(length);
		let filled = 0;
		while (filled < length && idx < conn.sndBuf.length) {
			const chunk = conn.sndBuf[idx];
			const take = Math.min(length - filled, chunk.length - off);
			out.set(chunk.subarray(off, off + take), filled);
			filled += take;
			off = 0;
			idx++;
		}
		return out;
	}

	// Sends as much buffered data as the guest window and the NIC RX ring allow.
	private pumpTcp(conn: TcpConn): void {
		if (conn.state === 'CLOSED' || conn.state === 'SYN_SENT' || this.closed) return;
		let queuedAny = false;
		while (conn.sndSent < conn.sndBufBytes) {
			const inFlight = (conn.hostSeq - conn.sndUna) >>> 0;
			const room = conn.sndWnd - inFlight;
			if (room <= 0) break;
			const segLen = Math.min(conn.mss, room, conn.sndBufBytes - conn.sndSent);
			const isLast = conn.sndSent + segLen >= conn.sndBufBytes;
			const seg = this.readSndBuf(conn, conn.sndSent, segLen);
			const ok = this.sendTcpSegment(
				conn.remoteIp, conn.remotePort, conn.guestIp, conn.guestPort,
				conn.hostSeq, conn.guestSeq, isLast ? (TCP_FLAG_PSH | TCP_FLAG_ACK) : TCP_FLAG_ACK,
				seg, 0, segLen, false, true
			);
			if (!ok) break;
			conn.hostSeq = (conn.hostSeq + segLen) >>> 0;
			conn.sndSent += segLen;
			queuedAny = true;
		}
		if (queuedAny) this.nic.flushRxIrq();
		if (conn.finQueued && !conn.finSent && conn.sndSent >= conn.sndBufBytes) {
			const ok = this.sendTcpSegment(
				conn.remoteIp, conn.remotePort, conn.guestIp, conn.guestPort,
				conn.hostSeq, conn.guestSeq, TCP_FLAG_FIN | TCP_FLAG_ACK, null, 0, 0, false, false
			);
			if (ok) {
				conn.finSent = true;
				conn.hostSeq = (conn.hostSeq + 1) >>> 0;
			}
		}
		this.armTcpTimer(conn);
	}

	private armTcpTimer(conn: TcpConn): void {
		const inFlight = (conn.hostSeq - conn.sndUna) >>> 0;
		const blocked = conn.sndSent < conn.sndBufBytes || (conn.finQueued && !conn.finSent);
		if (inFlight === 0 && !blocked) {
			if (conn.rtoTimer !== null) {
				clearTimeout(conn.rtoTimer);
				conn.rtoTimer = null;
			}
			return;
		}
		if (conn.rtoTimer !== null || typeof setTimeout !== 'function') return;
		conn.rtoTimer = setTimeout(() => {
			conn.rtoTimer = null;
			this.onTcpTimeout(conn);
		}, conn.rtoMs);
	}

	private onTcpTimeout(conn: TcpConn): void {
		if (conn.state === 'CLOSED' || this.closed) return;
		const inFlight = (conn.hostSeq - conn.sndUna) >>> 0;
		if (inFlight > 0) {
			this.rewindTcp(conn);
			conn.rtoMs = Math.min(TCP_RTO_MAX_MS, conn.rtoMs * 2);
		} else if (conn.sndWnd === 0 && conn.sndSent < conn.sndBufBytes) {
			// zero window probe: one byte past the window makes the guest re-advertise. SND.NXT
			// stays put, since a guest with a closed window drops the byte and would otherwise
			// see every later segment one byte ahead of what it expects.
			const seg = this.readSndBuf(conn, conn.sndSent, 1);
			this.sendTcpSegment(
				conn.remoteIp, conn.remotePort, conn.guestIp, conn.guestPort,
				conn.hostSeq, conn.guestSeq, TCP_FLAG_ACK, seg, 0, 1, false, false
			);
			conn.rtoMs = Math.min(TCP_RTO_MAX_MS, conn.rtoMs * 2);
			this.armTcpTimer(conn);
			return;
		}
		this.pumpTcp(conn);
	}

	// Go-back-N: resend everything from the oldest unacknowledged byte.
	private rewindTcp(conn: TcpConn): void {
		conn.hostSeq = conn.sndUna;
		conn.sndSent = 0;
		conn.finSent = false;
		conn.dupAcks = 0;
	}

	private onGuestAck(conn: TcpConn, ack: number, window: number, payloadLen: number): void {
		let inFlight = (conn.hostSeq - conn.sndUna) >>> 0;
		const acked = (ack - conn.sndUna) | 0;
		const prevWnd = conn.sndWnd;
		if (acked > inFlight && !conn.finSent && acked - inFlight <= conn.sndBufBytes - conn.sndSent) {
			// the guest kept a zero window probe byte that SND.NXT did not count
			conn.sndSent += acked - inFlight;
			conn.hostSeq = ack >>> 0;
			inFlight = acked;
		}
		conn.sndWnd = window;
		if (acked > 0 && acked <= inFlight) {
			const dataAcked = Math.min(acked, conn.sndBufBytes);
			this.grantStreamCredit(conn, dataAcked);
			let drop = dataAcked;
			while (drop > 0 && conn.sndBuf.length > 0) {
				const head = conn.sndBuf[0];
				if (head.length <= drop) {
					conn.sndBuf.shift();
					drop -= head.length;
				} else {
					conn.sndBuf[0] = head.subarray(drop);
					drop = 0;
				}
			}
			conn.sndBufBytes -= dataAcked;
			conn.sndSent = Math.max(0, conn.sndSent - dataAcked);
			conn.sndUna = ack >>> 0;
			conn.dupAcks = 0;
			conn.rtoMs = TCP_RTO_MIN_MS;
			if (conn.rtoTimer !== null) {
				clearTimeout(conn.rtoTimer);
				conn.rtoTimer = null;
			}
			if (conn.finSent && conn.sndUna === conn.hostSeq) {
				if (conn.guestFin) {
					this.destroyTcp(conn);
				} else {
					// our side is done; keep the entry briefly so the guest's FIN gets an ACK
					conn.closedAtMs = this.now();
				}
				return;
			}
		} else if (acked === 0 && inFlight > 0 && payloadLen === 0 && window === prevWnd) {
			conn.dupAcks++;
			if (conn.dupAcks === 3) this.rewindTcp(conn);
		}
		this.pumpTcp(conn);
	}

	private drainAllTcpRx(): void {
		if (this.closed) return;
		for (const conn of this.tcpByKey.values()) {
			if (conn.sndSent < conn.sndBufBytes || (conn.finQueued && !conn.finSent)) {
				this.pumpTcp(conn);
			}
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
		if (flow.broadcast) {
			// an answer on a broadcast stream names the member it came from
			if (length < 6) return;
			const srcVip = vipFrom(buf, offset);
			const srcPort = (buf[offset + 4] | (buf[offset + 5] << 8)) & 0xFFFF;
			this.sendUdpPacket(srcVip, srcPort, flow.guestIp, flow.guestPort, buf, offset + 6, length - 6, this.guestMac);
			return;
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
		if (this.closed || !this.vlanEnabled) return;
		if (frame.length < ETH_HDR_LEN) return;
		this.st.framesFromGuest++;
		this.st.bytesFromGuest += frame.length;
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
		let replyMac: Uint8Array | null = null;
		if (targetIp === GATEWAY_IP || targetIp === DNS_IP) {
			replyMac = GATEWAY_MAC;
		} else {
			const peer = this.findPeerByIp(targetIp);
			if (peer) replyMac = peer.mac;
		}
		if (!replyMac) return;

		// Build 42-byte Ethernet + ARP reply in preallocated txBuf.
		const out = this.txBuf;
		// Ethernet header
		out.set(frame.subarray(6, 12), 0); // dst = requester MAC
		out.set(replyMac, 6); // src = target MAC
		out[12] = 0x08;
		out[13] = 0x06;
		// ARP payload
		out[14] = 0x00; out[15] = 0x01; // HTYPE = Ethernet
		out[16] = 0x08; out[17] = 0x00; // PTYPE = IPv4
		out[18] = 6; out[19] = 4; // HLEN, PLEN
		out[20] = 0x00; out[21] = 0x02; // OPER = Reply
		out.set(replyMac, 22); // SHA
		this.txView.setUint32(28, targetIp, false); // SPA
		out.set(frame.subarray(off + 8, off + 14), 32); // THA
		out.set(frame.subarray(off + 14, off + 18), 38); // TPA

		this.toGuest(out.subarray(0, 42));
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

		// Switch unicast frames destined to a registered local VLAN peer over BroadcastChannel.
		if (dstIp !== this.guestIp && this.findPeerByIp(dstIp)) {
			this.switchFrameToPeers(frame, dstIp);
			return;
		}

		// Switch non-DHCP broadcast frames across the local VLAN channel.
		if (this.isLocalBroadcastIp(dstIp) || isBroadcastMac(frame, 0)) {
			const isDhcpUdp =
				proto === IP_PROTO_UDP &&
				l4Len >= UDP_HDR_LEN &&
				(((frame[l4Off + 2] << 8) | frame[l4Off + 3]) === 67 ||
					((frame[l4Off + 2] << 8) | frame[l4Off + 3]) === 68);
			if (!isDhcpUdp) {
				this.switchFrameToPeers(frame, dstIp);
			}
		}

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

		this.toGuest(this.txBuf.subarray(0, icmpOff + copyLen));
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

		this.toGuest(this.txBuf.subarray(0, totalLen));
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

		// broadcast and multicast reach room members on the vLAN (LAN game discovery); without a
		// room nothing would answer, and the relay refuses those addresses anyway
		const subnetBroadcast = ((this.guestIp & SUBNET_MASK) | ~SUBNET_MASK) >>> 0;
		const isBroadcast = this.isLocalBroadcastIp(dstIp);
		if (isBroadcast) {
			if (!this.vlan.active || !this.vlan.udp || !this.vlan.joined) return;
			const host = dstIp === subnetBroadcast ? '255.255.255.255' : formatIpv4(dstIp);
			this.forwardUdpOverWisp(frame, srcIp, srcPort, dstIp, dstPort, host, dataOff, dataLen, false, null);
			const flow = this.udpByKey.get(`${srcPort}:${dstIp}:${dstPort}`);
			if (flow) flow.broadcast = true;
			return;
		}

		// General UDP flow over Wisp UDP stream (streamType = 2)
		const relayHost = this.relayHostFor(dstIp);
		if (relayHost === null || dstIp === GATEWAY_IP || dstIp === DNS_IP) return;
		this.forwardUdpOverWisp(frame, srcIp, srcPort, dstIp, dstPort, relayHost, dataOff, dataLen, false, null);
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
		// YIADDR = this.guestIp, SIADDR = 10.0.2.2
		this.txView.setUint32(dhcpOff + 16, this.guestIp, false);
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

		this.toGuest(this.txBuf.subarray(0, totalLen));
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
		if (q && q.qclass === 1 && (q.qtype === 1 || q.qtype === 28) && (frame[dataOff + 2] & 0x80) === 0) {
			const localIp = this.resolveLocalDnsIp(q.name);
			if (localIp !== null) {
				this.answerLocalDns(frame, srcIp, srcPort, dstIp, dataOff, q.qtype, q.endOff, localIp);
				return;
			}
			if (this.syntheticDns) {
				this.answerSyntheticDns(frame, srcIp, srcPort, dstIp, dataOff, q.name, q.qtype, q.endOff);
				return;
			}
		}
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
					this.toGuest(this.txBuf.subarray(0, totalLen));
					return;
				}
			}
		}

		const upstreamHost = dstIp === DNS_IP || dstIp === GATEWAY_IP ? UPSTREAM_DNS_IP_STR : formatIpv4(dstIp);
		this.forwardUdpOverWisp(frame, srcIp, srcPort, dstIp, 53, upstreamHost, dataOff, dataLen, true, cacheKey);
	}

	private answerLocalDns(
		frame: Uint8Array,
		srcIp: number,
		srcPort: number,
		dstIp: number,
		dataOff: number,
		qtype: number,
		questionEnd: number,
		ip: number
	): void {
		const questionLen = questionEnd - (dataOff + 12);
		const withAnswer = qtype === 1;
		const dnsLen = 12 + questionLen + (withAnswer ? 16 : 0);
		const udpOff = ETH_HDR_LEN + IP_HDR_LEN;
		const payloadOff = udpOff + UDP_HDR_LEN;
		const udpLen = UDP_HDR_LEN + dnsLen;
		const totalLen = ETH_HDR_LEN + IP_HDR_LEN + udpLen;
		if (totalLen > this.txBuf.length) return;

		this.writeEthIpHeader(this.guestMac, dstIp, srcIp, IP_PROTO_UDP, udpLen);
		const out = this.txBuf;
		out[payloadOff] = frame[dataOff];
		out[payloadOff + 1] = frame[dataOff + 1];
		out[payloadOff + 2] = 0x80 | (frame[dataOff + 2] & 0x01); // QR, echo RD
		out[payloadOff + 3] = 0x80; // RA, NOERROR
		this.txView.setUint16(payloadOff + 4, 1, false);
		this.txView.setUint16(payloadOff + 6, withAnswer ? 1 : 0, false);
		this.txView.setUint32(payloadOff + 8, 0, false);
		out.set(frame.subarray(dataOff + 12, questionEnd), payloadOff + 12);
		if (withAnswer) {
			let a = payloadOff + 12 + questionLen;
			out[a++] = 0xC0;
			out[a++] = 0x0C;
			this.txView.setUint16(a, 1, false); a += 2;
			this.txView.setUint16(a, 1, false); a += 2;
			this.txView.setUint32(a, SYNTHETIC_DNS_TTL_SEC, false); a += 4;
			this.txView.setUint16(a, 4, false); a += 2;
			this.txView.setUint32(a, ip >>> 0, false);
		}
		this.txView.setUint16(udpOff, 53, false);
		this.txView.setUint16(udpOff + 2, srcPort & 0xFFFF, false);
		this.txView.setUint16(udpOff + 4, udpLen, false);
		this.txView.setUint16(udpOff + 6, 0, false);
		let sum = transportChecksum(out, dstIp, srcIp, IP_PROTO_UDP, udpOff, udpLen);
		if (sum === 0) sum = 0xFFFF;
		this.txView.setUint16(udpOff + 6, sum, false);
		this.toGuest(out.subarray(0, totalLen));
	}

	// Answers A queries with a synthetic address and AAAA with no records (the guest stacks are
	// IPv4 only). Single-label names get NXDOMAIN so IE falls back to its www.<name>.com search.
	private answerSyntheticDns(
		frame: Uint8Array,
		srcIp: number,
		srcPort: number,
		dstIp: number,
		dataOff: number,
		name: string,
		qtype: number,
		questionEnd: number
	): void {
		const questionLen = questionEnd - (dataOff + 12);
		const nxdomain = name === '' || !name.includes('.') || name.endsWith('.local');
		const withAnswer = !nxdomain && qtype === 1;
		const dnsLen = 12 + questionLen + (withAnswer ? 16 : 0);
		const udpOff = ETH_HDR_LEN + IP_HDR_LEN;
		const payloadOff = udpOff + UDP_HDR_LEN;
		const udpLen = UDP_HDR_LEN + dnsLen;
		const totalLen = ETH_HDR_LEN + IP_HDR_LEN + udpLen;
		if (totalLen > this.txBuf.length) return;
		const ip = withAnswer ? this.syntheticIpFor(name) : 0;

		this.writeEthIpHeader(this.guestMac, dstIp, srcIp, IP_PROTO_UDP, udpLen);
		const out = this.txBuf;
		out[payloadOff] = frame[dataOff];
		out[payloadOff + 1] = frame[dataOff + 1];
		out[payloadOff + 2] = 0x80 | (frame[dataOff + 2] & 0x01); // QR, echo RD
		out[payloadOff + 3] = 0x80 | (nxdomain ? 3 : 0); // RA, RCODE
		this.txView.setUint16(payloadOff + 4, 1, false);
		this.txView.setUint16(payloadOff + 6, withAnswer ? 1 : 0, false);
		this.txView.setUint32(payloadOff + 8, 0, false);
		out.set(frame.subarray(dataOff + 12, questionEnd), payloadOff + 12);
		if (withAnswer) {
			let a = payloadOff + 12 + questionLen;
			out[a++] = 0xC0;
			out[a++] = 0x0C;
			this.txView.setUint16(a, 1, false); a += 2;
			this.txView.setUint16(a, 1, false); a += 2;
			this.txView.setUint32(a, SYNTHETIC_DNS_TTL_SEC, false); a += 4;
			this.txView.setUint16(a, 4, false); a += 2;
			this.txView.setUint32(a, ip, false);
		}
		this.txView.setUint16(udpOff, 53, false);
		this.txView.setUint16(udpOff + 2, srcPort & 0xFFFF, false);
		this.txView.setUint16(udpOff + 4, udpLen, false);
		this.txView.setUint16(udpOff + 6, 0, false);
		let sum = transportChecksum(out, dstIp, srcIp, IP_PROTO_UDP, udpOff, udpLen);
		if (sum === 0) sum = 0xFFFF;
		this.txView.setUint16(udpOff + 6, sum, false);
		this.toGuest(out.subarray(0, totalLen));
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
		const ackNum =
			((frame[l4Off + 8] << 24) | (frame[l4Off + 9] << 16) | (frame[l4Off + 10] << 8) | frame[l4Off + 11]) >>> 0;
		const dataOffset = ((frame[l4Off + 12] >>> 4) & 0x0F) * 4;
		if (dataOffset < TCP_HDR_LEN || dataOffset > l4Len) return;
		const flags = frame[l4Off + 13];
		const window = (frame[l4Off + 14] << 8) | frame[l4Off + 15];
		const payloadOff = l4Off + dataOffset;
		const payloadLen = l4Len - dataOffset;
		const key = `${srcPort}:${dstIp}:${dstPort}`;

		if ((flags & TCP_FLAG_RST) !== 0) {
			const existing = this.tcpByKey.get(key);
			if (existing) this.destroyTcp(existing);
			return;
		}

		if ((flags & TCP_FLAG_SYN) !== 0 && (flags & TCP_FLAG_ACK) === 0) {
			this.handleTcpSyn(frame, srcIp, srcPort, dstIp, dstPort, seq, window, l4Off, dataOffset, key);
			return;
		}

		const conn = this.tcpByKey.get(key);
		if (!conn) {
			if ((flags & TCP_FLAG_FIN) !== 0) {
				// late FIN for a connection we already finished: ACK it so the guest closes cleanly
				this.sendTcpSegment(
					dstIp, dstPort, srcIp, srcPort, ackNum, (seq + payloadLen + 1) >>> 0,
					TCP_FLAG_ACK, null, 0, 0, false, false
				);
			} else if ((flags & TCP_FLAG_ACK) !== 0) {
				this.sendTcpSegment(
					dstIp, dstPort, srcIp, srcPort, ackNum, (seq + payloadLen) >>> 0,
					TCP_FLAG_RST, null, 0, 0, false, false
				);
			}
			return;
		}

		if (conn.state === 'SYN_SENT') {
			// the guest listener answers the bridge's SYN for a vLAN ACCEPT
			if ((flags & (TCP_FLAG_SYN | TCP_FLAG_ACK)) === (TCP_FLAG_SYN | TCP_FLAG_ACK) && ackNum === conn.sndUna) {
				conn.guestSeq = (seq + 1) >>> 0;
				conn.sndWnd = window;
				for (let p = l4Off + TCP_HDR_LEN; p + 1 < l4Off + dataOffset; ) {
					const kind = frame[p];
					if (kind === 0) break;
					if (kind === 1) {
						p++;
						continue;
					}
					const len = frame[p + 1];
					if (len < 2) break;
					if (kind === 2 && len === 4) conn.mss = Math.max(64, Math.min(TCP_MSS, (frame[p + 2] << 8) | frame[p + 3]));
					p += len;
				}
				conn.state = 'ESTABLISHED';
				this.sendTcpAck(conn);
				this.pumpTcp(conn);
			}
			return;
		}

		if (conn.state === 'SYN_RCVD' && (flags & TCP_FLAG_ACK) !== 0) {
			conn.state = 'ESTABLISHED';
		}

		let needAck = false;
		if (payloadLen > 0) {
			const seqDiff = (seq - conn.guestSeq) | 0;
			if (seqDiff <= 0 && -seqDiff < payloadLen) {
				const overlap = -seqDiff;
				const freshLen = payloadLen - overlap;
				conn.guestSeq = (conn.guestSeq + freshLen) >>> 0;
				if (conn.proxy && conn.proxy.mode !== 'tunnel') {
					this.handleHttpProxyPayload(conn, frame, payloadOff + overlap, freshLen);
				} else {
					this.sendWispData(conn, frame, payloadOff + overlap, freshLen);
				}
			}
			// duplicates and out-of-order segments get a re-ACK of the expected sequence
			needAck = true;
		}
		if (conn.state === 'CLOSED') return;

		if ((flags & TCP_FLAG_ACK) !== 0) {
			this.onGuestAck(conn, ackNum, window, payloadLen);
			if (this.tcpByKey.get(key) !== conn) return;
		}

		if ((flags & TCP_FLAG_FIN) !== 0 && ((seq + payloadLen) >>> 0) === conn.guestSeq && !conn.guestFin) {
			conn.guestFin = true;
			conn.guestSeq = (conn.guestSeq + 1) >>> 0;
			needAck = true;
			const proxyIdle = conn.proxy !== undefined && conn.proxy.mode === 'reading';
			if (conn.finSent && conn.sndUna === conn.hostSeq) {
				this.sendTcpAck(conn);
				this.destroyTcp(conn);
				return;
			}
			if (proxyIdle || (!conn.proxy && !this.streamsById.has(conn.streamId))) {
				// nothing more can arrive for the guest: close our side too
				this.closeTcpToGuest(conn, false);
			}
		}

		// closeTcpToGuest above may have destroyed the connection
		if (needAck && this.tcpByKey.get(key) === conn) {
			this.sendTcpAck(conn);
		}
	}

	private sendTcpAck(conn: TcpConn): void {
		this.sendTcpSegment(
			conn.remoteIp, conn.remotePort, conn.guestIp, conn.guestPort,
			conn.hostSeq, conn.guestSeq, TCP_FLAG_ACK, null, 0, 0, false, false
		);
	}

	private sweepLingeringTcp(): void {
		const cutoff = this.now() - TCP_LINGER_MS;
		for (const conn of this.tcpByKey.values()) {
			if (conn.closedAtMs > 0 && conn.closedAtMs < cutoff) this.destroyTcp(conn);
		}
	}

	private handleTcpSyn(
		frame: Uint8Array,
		srcIp: number,
		srcPort: number,
		dstIp: number,
		dstPort: number,
		seq: number,
		window: number,
		l4Off: number,
		dataOffset: number,
		key: string
	): void {
		const old = this.tcpByKey.get(key);
		if (old) {
			if (old.state === 'SYN_RCVD' && ((old.guestSeq - 1) >>> 0) === seq) {
				// retransmitted SYN: our SYN|ACK was lost, so send it again
				this.sendTcpSegment(
					dstIp, dstPort, srcIp, srcPort, (old.hostSeq - 1) >>> 0, old.guestSeq,
					TCP_FLAG_SYN | TCP_FLAG_ACK, null, 0, 0, true, false
				);
				return;
			}
			this.destroyTcp(old);
		}
		this.sweepLingeringTcp();

		let mss = TCP_MSS;
		for (let p = l4Off + TCP_HDR_LEN; p < l4Off + dataOffset; ) {
			const kind = frame[p];
			if (kind === 0) break;
			if (kind === 1) {
				p++;
				continue;
			}
			const len = frame[p + 1];
			if (len < 2) break;
			if (kind === 2 && len === 4) mss = Math.max(64, Math.min(TCP_MSS, (frame[p + 2] << 8) | frame[p + 3]));
			p += len;
		}

		const isGateway = dstIp === GATEWAY_IP || dstIp === DNS_IP;
		const isExplicitProxy = dstIp === GATEWAY_IP && dstPort === HTTP_PROXY_PORT;
		// room members on the vLAN are reached as themselves, never through the HTTP proxy
		const isIntercepted = this.interceptHttp && dstPort === 80 && !isGateway && !this.isVlanIp(dstIp);
		const isLocalProxy = isExplicitProxy || isIntercepted || (isGateway && dstPort === 80);
		const relayHost = isLocalProxy ? null : this.relayHostFor(dstIp);
		const streamId = this.nextStreamId++;
		const initHostSeq = (0x10000000 + streamId * 0x10000) >>> 0;

		if (!isLocalProxy && (isGateway || relayHost === null)) {
			// nothing listens on the gateway, and a synthetic address from before a restore has
			// no name behind it any more
			this.sendTcpSegment(
				dstIp, dstPort, srcIp, srcPort, 0, (seq + 1) >>> 0,
				TCP_FLAG_RST | TCP_FLAG_ACK, null, 0, 0, false, false
			);
			return;
		}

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
			sndUna: (initHostSeq + 1) >>> 0,
			sndBuf: [],
			sndBufBytes: 0,
			sndSent: 0,
			sndWnd: window,
			mss,
			queuedAnyData: false,
			finQueued: false,
			finSent: false,
			guestFin: false,
			dupAcks: 0,
			rtoMs: TCP_RTO_MIN_MS,
			rtoTimer: null,
			closedAtMs: 0,
			...(isLocalProxy
				? {
						proxy: {
							mode: 'reading' as const,
							chunks: [],
							bufferedBytes: 0,
							headerEnd: -1,
							contentLength: 0,
							method: '',
							target: '',
							headers: {},
							interceptHost: isIntercepted ? this.relayHostFor(dstIp) : null,
						},
					}
				: {}),
		};
		this.tcpByKey.set(key, conn);
		if (!isLocalProxy && relayHost !== null) {
			this.streamsById.set(streamId, conn);
			conn.connectAtMs = this.now();
			this.st.connectsTotal++;
			this.sendWispConnect(streamId, WISP_STREAM_TCP, dstPort, relayHost);
		}
		this.sendTcpSegment(
			dstIp, dstPort, srcIp, srcPort, conn.hostSeq, conn.guestSeq,
			TCP_FLAG_SYN | TCP_FLAG_ACK, null, 0, 0, true, false
		);
		conn.hostSeq = (conn.hostSeq + 1) >>> 0;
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
			// HTTP/1.0 browsers such as IE 2 send no Host header; intercepted connections still
			// know the name from the synthetic DNS address they were opened to
			const host = proxy.headers['host'] || proxy.interceptHost || '10.0.2.2:8080';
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
			// Answer Windows NCSI HTTP connectivity probes locally so Vista-Win11 show Internet access.
			if (h === 'www.msftncsi.com' && parsed.pathname === '/ncsi.txt') {
				this.sendHttpProxyResponse(conn, {
					status: 200,
					statusText: 'OK',
					headers: { 'content-type': 'text/plain' },
					body: textEncoder.encode('Microsoft NCSI'),
				});
				return;
			}
			if (h === 'www.msftconnecttest.com' && parsed.pathname === '/connecttest.txt') {
				this.sendHttpProxyResponse(conn, {
					status: 200,
					statusText: 'OK',
					headers: { 'content-type': 'text/plain' },
					body: textEncoder.encode('Microsoft Connect Test'),
				});
				return;
			}
			// Canonicalize URL (strips explicit :80 from Host: google.com:80 so upgradeToHttps hits port 443).
			resolvedUrl = parsed.href;
		} catch {
			this.sendHttpProxyError(conn, 400, 'Bad Request', 'Invalid target URL.');
			return;
		}

		void fetchForGuest(
			{ method: proxy.method, url: resolvedUrl, headers: proxy.headers, body },
			this.httpFetcher
		)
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
		const statusText = resp.statusText || defaultStatusText(status);
		const lines: string[] = [`HTTP/1.1 ${status} ${statusText}`];
		let hasContentType = false;
		let isChunked = false;
		for (const [rawKey, rawVal] of Object.entries(resp.headers)) {
			const key = rawKey.toLowerCase();
			if (key === 'transfer-encoding' && /\bchunked\b/i.test(rawVal)) {
				isChunked = true;
			}
			if (HOP_BY_HOP_HEADERS.has(key)) continue;
			if (key === 'content-type') hasContentType = true;
			let val = rawVal;
			// Rewrite https:// and protocol-relative // redirects to http:// so 16-bit browsers follow them through 10.0.2.2:8080.
			if (key === 'location') {
				val = rewriteRedirectLocation(val);
			}
			if (key === 'set-cookie') {
				// fetch joins repeated Set-Cookie headers with ", "; split them back apart
				for (const cookie of val.split(/,\s*(?=[^;,=\s]+=)/)) lines.push(`${rawKey}: ${cookie}`);
				continue;
			}
			lines.push(`${rawKey}: ${val}`);
		}
		const responseBody = isChunked ? decodeChunkedBody(resp.body) : resp.body;
		if (!hasContentType) {
			lines.push('Content-Type: application/octet-stream');
		}
		lines.push(`Content-Length: ${responseBody.length}`);
		lines.push('Connection: close');
		lines.push('X-VibeDOS-Proxy: Wisp-TLS-Offload');
		lines.push('', '');

		const headerBytes = textEncoder.encode(lines.join('\r\n'));
		const full = new Uint8Array(headerBytes.length + responseBody.length);
		full.set(headerBytes, 0);
		if (responseBody.length > 0) {
			full.set(responseBody, headerBytes.length);
		}
		if (conn.proxy) conn.proxy.mode = 'fetching';
		this.queueTcpToGuest(conn, full, 0, full.length);
		this.closeTcpToGuest(conn, false);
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
		this.txView.setUint16(tcpOff + 14, this.guestRxWindow(dstPort, srcIp, srcPort), false);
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

		return this.toGuest(this.txBuf.subarray(0, frameLen), deferIrq);
	}
}
