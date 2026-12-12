// HTTP endpoint for guest sockets that the Winsock HLE (guestWinsockHle.ts) opens to port 80 or to
// the proxy address 10.0.2.2:8080. The guest browser speaks plain HTTP/1.0 or 1.1 into one end of
// an in-page stream pair; this end parses the request, fetches it on the host through
// retroProxy.fetchForGuest (HTTPS upgrade, windows-1252 transcoding, https:// links rewritten to
// http://) and writes one response back, then closes, so old browsers never meet modern TLS.
//
// The status line repeats the request's own version: Internet Explorer 2.0 and other HTTP/1.0
// clients get "HTTP/1.0", and a body is always delimited by Content-Length plus the close.

import { fetchForGuest, type RetroFetcher, type RetroFetchResponse } from './retroProxy';
import { createLoopbackPair, type WinNetStream } from '../nt/x86hle/wispStream';

const MAX_REQUEST_BYTES = 2 * 1024 * 1024;

// response headers that describe the upstream connection or encoding, not this one
const DROPPED_HEADERS = new Set([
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
	'alt-svc',
]);

const latin1 = new TextDecoder('latin1');
const encoder = new TextEncoder();

export interface GuestHttpRequest {
	method: string;
	target: string;
	version: '1.0' | '1.1';
	headers: Record<string, string>;
	body: Uint8Array | undefined;
}

function headerEnd(buf: Uint8Array): number {
	for (let i = 0; i + 3 < buf.length; i++) {
		if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) return i + 4;
	}
	return -1;
}

// null while the request is incomplete; throws on a malformed request line
export function parseGuestHttpRequest(buf: Uint8Array): GuestHttpRequest | null {
	const end = headerEnd(buf);
	if (end < 0) return null;
	const lines = latin1.decode(buf.subarray(0, end - 4)).split('\r\n');
	const m = /^([A-Za-z]+)\s+(\S+)\s+HTTP\/1\.([01])$/.exec((lines[0] ?? '').trim());
	if (!m) throw new Error('malformed HTTP request line');
	const headers: Record<string, string> = {};
	for (let i = 1; i < lines.length; i++) {
		const colon = lines[i].indexOf(':');
		if (colon > 0) headers[lines[i].slice(0, colon).trim().toLowerCase()] = lines[i].slice(colon + 1).trim();
	}
	const length = Math.max(0, Number.parseInt(headers['content-length'] ?? '0', 10) || 0);
	if (buf.length - end < length) return null;
	return {
		method: m[1].toUpperCase(),
		target: m[2],
		version: m[3] === '0' ? '1.0' : '1.1',
		headers,
		body: length > 0 ? buf.slice(end, end + length) : undefined,
	};
}

// Absolute URL of a request: proxy requests carry it, origin requests carry a path and maybe a
// Host header (IE 2 sends none, so the name the socket was opened to fills in).
export function guestRequestUrl(req: GuestHttpRequest, connectHost: string, connectPort: number): string {
	if (/^https?:\/\//i.test(req.target)) return req.target;
	const host = req.headers['host'] || (connectPort === 80 ? connectHost : `${connectHost}:${connectPort}`);
	return `http://${host}${req.target.startsWith('/') ? req.target : '/' + req.target}`;
}

export function buildGuestHttpResponse(resp: RetroFetchResponse, version: '1.0' | '1.1'): Uint8Array {
	const lines = [`HTTP/${version} ${resp.status || 200} ${resp.statusText || 'OK'}`];
	let hasType = false;
	for (const [rawKey, rawVal] of Object.entries(resp.headers)) {
		const key = rawKey.toLowerCase();
		if (DROPPED_HEADERS.has(key)) continue;
		if (key === 'content-type') hasType = true;
		let val = rawVal;
		if (key === 'location') {
			if (/^https:\/\//i.test(val)) val = 'http://' + val.slice(8);
			else if (val.startsWith('//')) val = 'http:' + val;
		}
		if (key === 'set-cookie') {
			// fetch joins repeated Set-Cookie headers with ", "; old browsers want one per line
			for (const cookie of val.split(/,\s*(?=[^;,=\s]+=)/)) lines.push(`Set-Cookie: ${cookie}`);
			continue;
		}
		lines.push(`${rawKey}: ${val}`);
	}
	if (!hasType) lines.push('Content-Type: application/octet-stream');
	lines.push(`Content-Length: ${resp.body.length}`, 'Connection: close', '', '');
	const head = encoder.encode(lines.join('\r\n'));
	const out = new Uint8Array(head.length + resp.body.length);
	out.set(head, 0);
	out.set(resp.body, head.length);
	return out;
}

function errorResponse(status: number, text: string, detail: string): RetroFetchResponse {
	const html = `<html><head><title>${status} ${text}</title></head><body><h1>${status} ${text}</h1><p>${detail}</p></body></html>`;
	return { status, statusText: text, headers: { 'content-type': 'text/html; charset=iso-8859-1' }, body: encoder.encode(html) };
}

// The guest's end of a new HTTP connection to connectHost:connectPort. CONNECT is refused: a
// browser that tunnels TLS through the proxy would need the TLS the guest cannot do.
export function openGuestHttpStream(connectHost: string, connectPort: number, fetcher: RetroFetcher): WinNetStream {
	const [guest, server] = createLoopbackPair('10.0.2.15', 1024, connectHost, connectPort);
	const chunks: Uint8Array[] = [];
	let total = 0;
	let started = false;
	const reply = (resp: RetroFetchResponse, version: '1.0' | '1.1'): void => {
		if (server.closed) return;
		server.send(buildGuestHttpResponse(resp, version));
		server.close();
	};
	server.onReadable = () => {
		if (started) {
			// drain whatever else arrives so the pair never buffers it
			while (server.read(65536) !== null);
			return;
		}
		for (let d = server.read(65536); d !== null; d = server.read(65536)) {
			chunks.push(d);
			total += d.byteLength;
		}
		if (total > MAX_REQUEST_BYTES) {
			started = true;
			reply(errorResponse(413, 'Payload Too Large', 'The request exceeded 2 MiB.'), '1.0');
			return;
		}
		const buf = new Uint8Array(total);
		let off = 0;
		for (const c of chunks) {
			buf.set(c, off);
			off += c.byteLength;
		}
		let req: GuestHttpRequest | null;
		try {
			req = parseGuestHttpRequest(buf);
		} catch {
			started = true;
			reply(errorResponse(400, 'Bad Request', 'Malformed HTTP request line.'), '1.0');
			return;
		}
		if (req === null) return;
		started = true;
		const version = req.version;
		if (req.method === 'CONNECT') {
			reply(errorResponse(501, 'Not Implemented', 'TLS tunnels are not available to this guest; use http:// URLs.'), version);
			return;
		}
		const url = guestRequestUrl(req, connectHost, connectPort);
		void fetchForGuest({ method: req.method, url, headers: req.headers, body: req.body }, fetcher)
			.then((resp) => reply(resp, version))
			.catch((err: unknown) => {
				const msg = err instanceof Error ? err.message : String(err);
				reply(errorResponse(502, 'Bad Gateway', `Host fetch failed: ${msg}`), version);
			});
	};
	return guest;
}
