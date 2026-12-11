// Winsock streams carried straight over the Wisp relay: one WebSocket, one Wisp stream per guest
// socket. connect() is a Wisp CONNECT with the host name, so name resolution happens at the relay;
// send() is a DATA packet and recv() reads what the relay sent. No NIC, IP or TCP state sits in
// between, so the relay is the only limit on throughput.

import { getRelayUrl, reportRelayFailure } from '../../dom/relayEndpoints';

const WISP_CONNECT = 0x01;
const WISP_DATA = 0x02;
const WISP_CONTINUE = 0x03;
const WISP_CLOSE = 0x04;
const WISP_CLOSE_VOLUNTARY = 0x02;

export type WinNetStreamKind = 'tcp' | 'udp';

export interface WinNetStream {
	readonly kind: WinNetStreamKind;
	readonly host: string;
	readonly port: number;
	// bytes (tcp) or datagrams (udp) the relay delivered that recv has not taken yet
	readonly available: number;
	readonly closed: boolean;
	// Wisp close reason, 0 while open; 0x02 is a clean close by the remote end
	readonly closeReason: number;
	send(data: Uint8Array): void;
	// tcp: up to max bytes; udp: one whole datagram (cut to max). null when nothing is queued
	read(max: number, peek?: boolean): Uint8Array | null;
	// resolves once data is queued or the stream closed, or after timeoutMs (0 = no timeout)
	waitReadable(timeoutMs?: number): Promise<void>;
	close(): void;
	onReadable: (() => void) | null;
}

export type WinNetStreamOpener = (host: string, port: number, kind: WinNetStreamKind) => WinNetStream;

export interface WispMuxStats {
	streamsOpen: number;
	streamsTotal: number;
	packetsIn: number;
	packetsOut: number;
	bytesIn: number;
	bytesOut: number;
	// CONNECT to first DATA from the relay, smoothed (ms); 0 until a stream has answered
	relayLatencyMs: number;
}

interface WebSocketLike {
	binaryType: string;
	readyState: number;
	onopen: (() => void) | null;
	onmessage: ((ev: { data: unknown }) => void) | null;
	onclose: (() => void) | null;
	onerror: (() => void) | null;
	send(data: Uint8Array): void;
	close(): void;
}

class MuxStream implements WinNetStream {
	onReadable: (() => void) | null = null;
	closed = false;
	closeReason = 0;
	credit: number;
	readonly outQueue: Uint8Array[] = [];
	private readonly inQueue: Uint8Array[] = [];
	private inBytes = 0;
	private waiters: Array<() => void> = [];
	readonly openedAt: number;
	answered = false;

	constructor(
		private readonly mux: WispMux,
		readonly id: number,
		readonly kind: WinNetStreamKind,
		readonly host: string,
		readonly port: number,
		credit: number,
	) {
		this.credit = credit;
		this.openedAt = mux.now();
	}

	get available(): number {
		return this.kind === 'udp' ? this.inQueue.length : this.inBytes;
	}

	send(data: Uint8Array): void {
		if (this.closed || data.byteLength === 0) return;
		this.mux.sendData(this, data);
	}

	read(max: number, peek = false): Uint8Array | null {
		if (this.inQueue.length === 0 || max <= 0) return null;
		if (this.kind === 'udp') {
			const dgram = this.inQueue[0];
			if (!peek) {
				this.inQueue.shift();
				this.inBytes -= dgram.byteLength;
			}
			return dgram.byteLength > max ? dgram.subarray(0, max) : dgram;
		}
		const want = Math.min(max, this.inBytes);
		const out = new Uint8Array(want);
		let filled = 0;
		let i = 0;
		while (filled < want) {
			const head = this.inQueue[i];
			const take = Math.min(want - filled, head.byteLength);
			out.set(head.subarray(0, take), filled);
			filled += take;
			if (peek) {
				i++;
			} else if (take === head.byteLength) {
				this.inQueue.shift();
			} else {
				this.inQueue[0] = head.subarray(take);
			}
		}
		if (!peek) this.inBytes -= want;
		return out;
	}

	waitReadable(timeoutMs = 0): Promise<void> {
		if (this.inQueue.length > 0 || this.closed) return Promise.resolve();
		return new Promise((resolve) => {
			let timer: ReturnType<typeof setTimeout> | null = null;
			const done = (): void => {
				if (timer !== null) clearTimeout(timer);
				resolve();
			};
			this.waiters.push(done);
			if (timeoutMs > 0) {
				timer = setTimeout(() => {
					this.waiters = this.waiters.filter((w) => w !== done);
					resolve();
				}, timeoutMs);
			}
		});
	}

	push(payload: Uint8Array): void {
		this.inQueue.push(payload);
		this.inBytes += payload.byteLength;
		this.wake();
	}

	markClosed(reason: number): void {
		if (this.closed) return;
		this.closed = true;
		this.closeReason = reason;
		this.wake();
	}

	private wake(): void {
		const w = this.waiters;
		this.waiters = [];
		for (const fn of w) fn();
		this.onReadable?.();
	}

	close(): void {
		if (this.closed) return;
		this.markClosed(WISP_CLOSE_VOLUNTARY);
		this.mux.closeStream(this);
	}
}

export class WispMux {
	private ws: WebSocketLike | null = null;
	private open = false;
	private url = '';
	private nextId = 1;
	private initialCredit = 128;
	private readonly streams = new Map<number, MuxStream>();
	private readonly preOpen: Uint8Array[] = [];
	private readonly st: WispMuxStats = {
		streamsOpen: 0, streamsTotal: 0, packetsIn: 0, packetsOut: 0, bytesIn: 0, bytesOut: 0, relayLatencyMs: 0,
	};

	constructor(
		private readonly wsFactory: (url: string) => WebSocketLike = (url) => new WebSocket(url) as unknown as WebSocketLike,
		private readonly fixedUrl: string | null = null,
		readonly now: () => number = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
	) {}

	stats(): WispMuxStats {
		return { ...this.st, streamsOpen: this.streams.size };
	}

	openStream(host: string, port: number, kind: WinNetStreamKind): WinNetStream {
		this.ensureSocket();
		const id = this.nextId++;
		const s = new MuxStream(this, id, kind, host, port, this.initialCredit);
		this.streams.set(id, s);
		this.st.streamsTotal++;
		const name = new TextEncoder().encode(host);
		const pkt = new Uint8Array(8 + name.byteLength);
		const v = new DataView(pkt.buffer);
		pkt[0] = WISP_CONNECT;
		v.setUint32(1, id, true);
		pkt[5] = kind === 'tcp' ? 0x01 : 0x02;
		v.setUint16(6, port & 0xFFFF, true);
		pkt.set(name, 8);
		this.wire(pkt);
		return s;
	}

	sendData(s: MuxStream, data: Uint8Array): void {
		const pkt = new Uint8Array(5 + data.byteLength);
		pkt[0] = WISP_DATA;
		new DataView(pkt.buffer).setUint32(1, s.id, true);
		pkt.set(data, 5);
		this.st.bytesOut += data.byteLength;
		// the relay's CONTINUE credit is its own buffer, so packets past it wait here instead of
		// being dropped; nothing else holds the guest back
		if (s.kind === 'tcp' && (s.credit <= 0 || s.outQueue.length > 0)) {
			s.outQueue.push(pkt);
			return;
		}
		if (s.kind === 'tcp') s.credit--;
		this.wire(pkt);
	}

	closeStream(s: MuxStream): void {
		if (!this.streams.delete(s.id)) return;
		const pkt = new Uint8Array(6);
		pkt[0] = WISP_CLOSE;
		new DataView(pkt.buffer).setUint32(1, s.id, true);
		pkt[5] = WISP_CLOSE_VOLUNTARY;
		this.wire(pkt);
	}

	private wire(pkt: Uint8Array): void {
		if (this.ws && this.open) {
			try {
				this.ws.send(pkt);
				this.st.packetsOut++;
			} catch {
				// onclose fails the streams
			}
			return;
		}
		this.preOpen.push(pkt);
	}

	private ensureSocket(): void {
		if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
		const url = this.fixedUrl ?? getRelayUrl();
		const ws = this.wsFactory(url);
		ws.binaryType = 'arraybuffer';
		this.ws = ws;
		this.url = url;
		this.open = ws.readyState === 1;
		ws.onopen = () => {
			if (this.ws !== ws) return;
			this.open = true;
			const q = this.preOpen.splice(0);
			for (const p of q) this.wire(p);
		};
		ws.onmessage = (ev) => {
			if (this.ws !== ws) return;
			const d = ev.data;
			if (d instanceof ArrayBuffer) this.onPacket(new Uint8Array(d));
			else if (ArrayBuffer.isView(d)) this.onPacket(new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
		};
		ws.onerror = () => undefined;
		ws.onclose = () => {
			if (this.ws !== ws) return;
			this.ws = null;
			this.open = false;
			this.preOpen.length = 0;
			if (this.fixedUrl === null) reportRelayFailure(this.url);
			for (const s of this.streams.values()) s.markClosed(0x03);
			this.streams.clear();
		};
	}

	private onPacket(pkt: Uint8Array): void {
		if (pkt.byteLength < 5) return;
		this.st.packetsIn++;
		const v = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
		const type = pkt[0];
		const id = v.getUint32(1, true);
		if (type === WISP_CONTINUE) {
			if (pkt.byteLength < 9) return;
			const credit = v.getUint32(5, true);
			if (id === 0) {
				this.initialCredit = Math.max(1, credit);
				return;
			}
			const s = this.streams.get(id);
			if (!s) return;
			s.credit = credit;
			while (s.credit > 0 && s.outQueue.length > 0) {
				s.credit--;
				this.wire(s.outQueue.shift()!);
			}
			return;
		}
		const s = this.streams.get(id);
		if (!s) return;
		if (type === WISP_DATA) {
			if (!s.answered) {
				s.answered = true;
				const ms = this.now() - s.openedAt;
				this.st.relayLatencyMs = this.st.relayLatencyMs === 0 ? ms : this.st.relayLatencyMs * 0.8 + ms * 0.2;
			}
			const payload = pkt.slice(5);
			this.st.bytesIn += payload.byteLength;
			s.push(payload);
			return;
		}
		if (type === WISP_CLOSE) {
			this.streams.delete(id);
			s.markClosed(pkt.byteLength >= 6 ? pkt[5] : WISP_CLOSE_VOLUNTARY);
		}
	}
}

let sharedMux: WispMux | null = null;

// one relay connection for every HLE process in the page or worker; null outside a browser
// context (node tests keep the fetch based HTTP bridge)
export function defaultWinNetStreamOpener(): WinNetStreamOpener | null {
	if (typeof WebSocket !== 'function' || typeof location === 'undefined') return null;
	return (host, port, kind) => {
		sharedMux ??= new WispMux();
		return sharedMux.openStream(host, port, kind);
	};
}

export function winNetStreamStats(): WispMuxStats | null {
	return sharedMux ? sharedMux.stats() : null;
}
