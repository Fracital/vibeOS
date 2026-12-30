// Winsock streams carried straight over the Wisp relay: one WebSocket, one Wisp stream per guest
// socket. connect() is a Wisp CONNECT with the host name, so name resolution happens at the relay;
// send() is a DATA packet and recv() reads what the relay sent. No NIC, IP or TCP state sits in
// between, so the relay is the only limit on throughput.
//
// The mux offers Wisp v2 ('wisp-v2' subprotocol) and names back what the relay's INFO offers:
// stream-open confirmation (0x05) so connect() learns about a refusal before the first recv,
// download byte credit (0xE2, granted as the guest reads) and upload byte credit (0xE4). A relay
// that answers v1 gets the v1 protocol unchanged.

import { getRelayUrl, isRelayAvailable, reportRelayFailure } from '../../dom/relayEndpoints';
import { tryCreateNodeTcpStreamOpener } from './nodeTcpStream';
import {
	sharedLoopbackRouter,
	type LoopbackBindingHandle,
	type LoopbackConnection,
	type LoopbackRouter,
} from '../../dom/holyWispClient';
import { emptyVlanState, publishVlanState, registerVlanController, vlanRefusedText, type VlanAdapterState } from '../../dom/networkState';
import {
	EXT_CREDIT,
	EXT_STREAM_CONFIRM,
	EXT_UDP,
	EXT_UPLOAD_CREDIT,
	EXT_VLAN,
	VLAN_ANNOUNCE,
	VLAN_FLAG_UDP,
	VLAN_JOIN,
	VLAN_LEAVE,
	VLAN_LISTEN,
	VLAN_UNLISTEN,
	VLAN_WITHDRAW,
	buildVlan,
	loadVlanClientKey,
	parseVlan,
	vipFrom,
	vlanAnnounceBody,
	vlanJoinBody,
	vlanPortBody,
	WISP_INFO,
	WISP_V2_MAJOR,
	WISP_V2_PROTOCOL,
	buildCredit,
	buildInfo,
	le32,
	parseCreditLimit,
	parseInfo,
} from '../../dos/wispV2';

const WISP_CONNECT = 0x01;
const WISP_DATA = 0x02;
const WISP_CONTINUE = 0x03;
const WISP_CLOSE = 0x04;
const WISP_CLOSE_VOLUNTARY = 0x02;
const WISP_CLOSE_NETWORK = 0x03;
const WISP_CLOSE_TIMEOUT = 0x43;
const WISP_CLOSE_BLOCKED = 0x48;
const DEFAULT_WISP_HANDSHAKE_TIMEOUT_MS = 5_000;
const DEFAULT_RECONNECT_DELAYS_MS: readonly number[] = [250, 500, 1000, 1500];
const MAX_REPLAY_CLIENT_HELLO_BYTES = 4096;

// receive window granted per stream with 0xE2; the relay sends no more than this past what the
// guest has read, so a socket nobody reads stops the remote end instead of filling the page.
// A window caps one stream at window / RTT: 4 MiB keeps 100 MB/s at 40 ms (1 MiB stalled at 25)
export const WISP_STREAM_CREDIT_WINDOW = 4 * 1024 * 1024;
// a new grant goes out once the guest has read a quarter window, so the relay never sits idle on
// a window that is about to run out (at half window, a 40 ms round trip already stalls 25 MB/s)
const CREDIT_REGRANT_DIVISOR = 4;
// one DATA packet carries at most this much, so a large send() interleaves with other streams and
// a byte credit can be spent exactly
const MAX_DATA_PAYLOAD = 256 * 1024;
// send() blocks (or a non-blocking send stops short) while this much waits for relay credit
export const WISP_SEND_BUFFER_LIMIT = 256 * 1024;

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
	// true once the relay confirmed the TCP connection (0x05), or at once when it cannot tell
	readonly established: boolean;
	// bytes send() accepted that still wait for relay credit
	readonly bufferedAmount: number;
	send(data: Uint8Array): void;
	// tcp: up to max bytes; udp: one whole datagram (cut to max). null when nothing is queued
	read(max: number, peek?: boolean): Uint8Array | null;
	// resolves once data is queued or the stream closed, or after timeoutMs (0 = no timeout)
	waitReadable(timeoutMs?: number): Promise<void>;
	// resolves once the stream is established or closed, or after timeoutMs (0 = no timeout)
	waitEstablished(timeoutMs?: number): Promise<void>;
	// resolves once bufferedAmount drops under the send limit or the stream closed
	waitWritable(timeoutMs?: number): Promise<void>;
	close(): void;
	// any change a waiter may care about: data, close, establishment, send buffer drained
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
	// CONNECT to the relay's first answer (confirmation or DATA), smoothed (ms); 0 until one answered
	relayLatencyMs: number;
	// what the handshake settled: 1 or 2, and the v2 extensions in use
	version: number;
	streamConfirm: boolean;
	downloadCredit: boolean;
	uploadCredit: boolean;
	creditGrants: number;
	// ms DATA waited in a send queue for credit, summed over all streams
	sendStallMs: number;
}

interface WebSocketLike {
	binaryType: string;
	readyState: number;
	protocol?: string;
	onopen: (() => void) | null;
	onmessage: ((ev: { data: unknown }) => void) | null;
	onclose: ((ev?: { code?: number }) => void) | null;
	onerror: (() => void) | null;
	send(data: Uint8Array): void;
	close(): void;
}

type Waiter = () => void;

function waitOn(list: Waiter[], ready: () => boolean, timeoutMs: number): Promise<void> {
	if (ready()) return Promise.resolve();
	return new Promise((resolve) => {
		let timer: ReturnType<typeof setTimeout> | null = null;
		const done = (): void => {
			if (timer !== null) clearTimeout(timer);
			resolve();
		};
		list.push(done);
		if (timeoutMs > 0) {
			timer = setTimeout(() => {
				const i = list.indexOf(done);
				if (i >= 0) list.splice(i, 1);
				resolve();
			}, timeoutMs);
		}
	});
}

function wakeAll(list: Waiter[]): void {
	const w = list.splice(0);
	for (const fn of w) fn();
}

class MuxStream implements WinNetStream {
	onReadable: (() => void) | null = null;
	closed = false;
	closeReason = 0;
	established = false;
	// packet credit from CONTINUE (v1, and v2 without 0xE4)
	credit: number;
	// 0xE4: payload bytes sent and the limit the relay granted, counted from the stream's start
	upSent = 0;
	upLimit = -1;
	// 0xE2: payload bytes the guest read and the limit granted to the relay
	rxRead = 0;
	rxGranted = 0;
	readonly outQueue: Uint8Array[] = [];
	outBytes = 0;
	stalledSince = 0;
	private readonly inQueue: Uint8Array[] = [];
	private inBytes = 0;
	private readonly readWaiters: Waiter[] = [];
	private readonly estWaiters: Waiter[] = [];
	private readonly writeWaiters: Waiter[] = [];
	readonly openedAt: number;
	answered = false;
	// Single TLS ClientHello (0x16) buffered before any server bytes arrive so a mid-reload
	// Wisp WebSocket drop (code 1001/1006) can transparently reconnect and replay it safely.
	replayClientHello: Uint8Array | null = null;
	sentTotalBytes = 0;

	constructor(
		private readonly mux: WispMux,
		public id: number,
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

	get bufferedAmount(): number {
		return this.outBytes;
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
		if (!peek) {
			this.inBytes -= want;
			this.rxRead += want;
			this.mux.grantCredit(this);
		}
		return out;
	}

	waitReadable(timeoutMs = 0): Promise<void> {
		return waitOn(this.readWaiters, () => this.inQueue.length > 0 || this.closed, timeoutMs);
	}

	waitEstablished(timeoutMs = 0): Promise<void> {
		return waitOn(this.estWaiters, () => this.established || this.closed, timeoutMs);
	}

	waitWritable(timeoutMs = 0): Promise<void> {
		return waitOn(this.writeWaiters, () => this.outBytes < WISP_SEND_BUFFER_LIMIT || this.closed, timeoutMs);
	}

	push(payload: Uint8Array): void {
		this.replayClientHello = null;
		this.inQueue.push(payload);
		this.inBytes += payload.byteLength;
		wakeAll(this.readWaiters);
		this.onReadable?.();
	}

	markEstablished(): void {
		if (this.established) return;
		this.established = true;
		wakeAll(this.estWaiters);
		this.onReadable?.();
	}

	// wasFull: the buffer was at the limit before this flush, so a blocked or WSAEWOULDBLOCK sender
	// is waiting to hear that there is room again
	drained(wasFull: boolean): void {
		if (this.outBytes >= WISP_SEND_BUFFER_LIMIT) return;
		const had = this.writeWaiters.length > 0;
		wakeAll(this.writeWaiters);
		if (had || wasFull) this.onReadable?.();
	}

	markClosed(reason: number): void {
		if (this.closed) return;
		this.closed = true;
		this.closeReason = reason;
		this.outQueue.length = 0;
		this.outBytes = 0;
		wakeAll(this.readWaiters);
		wakeAll(this.estWaiters);
		wakeAll(this.writeWaiters);
		this.onReadable?.();
	}

	close(): void {
		if (this.closed) return;
		this.markClosed(WISP_CLOSE_VOLUNTARY);
		this.mux.closeStream(this);
	}
}

export interface WispMuxOptions {
	// offer the 'wisp-v2' subprotocol (default on)
	offerV2?: boolean;
	creditWindow?: number;
	// fail a stalled WebSocket connect or v2 INFO/CONTINUE handshake quickly instead of waiting for guest timeouts (0 disables)
	handshakeTimeoutMs?: number;
	// bounded backoff delays (ms) when a live Wisp WebSocket closes with code 1001/1006 during an edge reload
	reconnectDelaysMs?: readonly number[];
	// virtual LAN (holyWisp 0xE6): false keeps the mux off it. The mux joins ROOM ('' is the lobby)
	// as NAME once something asks (vlanEnsure or a listener) and the relay offers the extension
	vlan?: false | { room?: string; name?: string; clientKey?: Uint8Array };
	// where the adapter state goes; publishVlanState('host', ...) in the page
	onVlanState?: (state: VlanAdapterState) => void;
}

// a TCP or UDP port this page listens on through the vLAN; each ACCEPT becomes a stream
export type VlanAcceptHandler = (stream: WinNetStream, info: { srcVip: number; srcPort: number; dstPort: number }) => void;

function hex(b: Uint8Array): string {
	return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

function dotted(hostOrderIp: number): string {
	const u = hostOrderIp >>> 0;
	return `${u >>> 24}.${(u >>> 16) & 0xff}.${(u >>> 8) & 0xff}.${u & 0xff}`;
}

export class WispMux {
	private ws: WebSocketLike | null = null;
	// socket open and the handshake done: CONNECTs and DATA may go out
	private ready = false;
	private v2 = false;
	private confirm = false;
	private creditWindow = 0;
	private uploadWindow = 0;
	private url = '';
	private nextId = 1;
	private initialCredit = 128;
	private readonly offerV2: boolean;
	private readonly wantCreditWindow: number;
	private readonly handshakeTimeoutMs: number;
	private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
	private readonly reconnectDelaysMs: readonly number[];
	private reconnectAttempt = 0;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	private readonly recoverableStreams: MuxStream[] = [];
	private readonly vlanOptions: false | { room?: string; name?: string; clientKey?: Uint8Array };
	private readonly onVlanState: ((state: VlanAdapterState) => void) | null;
	// the relay offered 0xE6 and the INFO named it back
	private vlanActive = false;
	// something asked for the vLAN: JOIN once ready, and again after a reconnect
	private vlanWanted = false;
	private vlanJoinSent = false;
	private readonly vlanListeners = new Map<string, VlanAcceptHandler>();
	private readonly vlan: VlanAdapterState = emptyVlanState('host');
	private readonly streams = new Map<number, MuxStream>();
	private readonly preOpen: Uint8Array[] = [];
	private readonly st: WispMuxStats = {
		streamsOpen: 0, streamsTotal: 0, packetsIn: 0, packetsOut: 0, bytesIn: 0, bytesOut: 0, relayLatencyMs: 0,
		version: 0, streamConfirm: false, downloadCredit: false, uploadCredit: false, creditGrants: 0, sendStallMs: 0,
	};

	constructor(
		private readonly wsFactory: (url: string, protocols?: string[]) => WebSocketLike = (url, protocols) =>
			new WebSocket(url, protocols) as unknown as WebSocketLike,
		private readonly fixedUrl: string | null = null,
		readonly now: () => number = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
		options: WispMuxOptions = {},
	) {
		this.offerV2 = options.offerV2 ?? true;
		this.wantCreditWindow = Math.max(16384, options.creditWindow ?? WISP_STREAM_CREDIT_WINDOW);
		this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_WISP_HANDSHAKE_TIMEOUT_MS;
		this.reconnectDelaysMs = options.reconnectDelaysMs ?? DEFAULT_RECONNECT_DELAYS_MS;
		this.vlanOptions = options.vlan ?? {};
		this.onVlanState = options.onVlanState ?? null;
	}

	vlanState(): VlanAdapterState {
		return { ...this.vlan, members: this.vlan.members.slice(), listeners: this.vlan.listeners.slice() };
	}

	private vlanChanged(): void {
		this.vlan.updatedAt = this.now();
		this.onVlanState?.(this.vlanState());
	}

	// connect when needed and JOIN; the state reports 'unsupported' when the relay has no vLAN
	vlanEnsure(): void {
		if (this.vlanOptions === false) {
			this.vlan.state = 'unsupported';
			this.vlan.lastError = 'vLAN disabled';
			this.vlanChanged();
			return;
		}
		this.vlanWanted = true;
		if (this.vlan.state === 'joined' && this.ws && this.ready) return;
		this.ensureSocket();
		if (this.ready) this.vlanSendJoin();
		else {
			this.vlan.state = 'connecting';
			this.vlanChanged();
		}
	}

	vlanRelease(): void {
		this.vlanWanted = false;
		if (this.vlanJoinSent && this.ws && this.ready) this.wireNow(buildVlan(0, VLAN_LEAVE));
		this.vlanJoinSent = false;
		this.vlanResetMembership('released');
	}

	vlanRenew(): void {
		if (this.vlanJoinSent && this.ws && this.ready) this.wireNow(buildVlan(0, VLAN_LEAVE));
		this.vlanJoinSent = false;
		this.vlanResetMembership('connecting');
		this.vlanEnsure();
	}

	// LISTEN on proto/port at this page's vIP (0xE6 VLAN_LISTEN) and optionally local-mode loopback;
	// returns the UNLISTEN cleanup.
	vlanListen(
		proto: 'tcp' | 'udp',
		port: number,
		onAccept: VlanAcceptHandler,
		options?: { localLoopback?: boolean; address?: string; reuseAddr?: boolean; router?: LoopbackRouter },
	): () => void {
		const key = `${proto}:${port}`;
		this.vlanListeners.set(key, onAccept);
		if (!this.vlan.listeners.some((l) => l.proto === proto && l.port === port)) this.vlan.listeners.push({ proto, port });

		let localBinding: LoopbackBindingHandle | null = null;
		if (options?.localLoopback) {
			const router = options.router ?? sharedLoopbackRouter;
			localBinding = router.bind({
				proto,
				address: options.address ?? '127.0.0.1',
				port,
				reuseAddr: options.reuseAddr ?? true,
				ownerId: 'wisp-vlan-0xe6',
			});
			localBinding.listen((conn) => {
				const stream = wrapLoopbackConnectionAsWinNetStream(conn, proto);
				const srcVip = conn.remoteAddress === '::1' ? 0x7f000001 : 0x7f000001;
				onAccept(stream, { srcVip, srcPort: conn.remotePort, dstPort: conn.localPort });
			});
		}

		if (this.vlan.state === 'joined' && this.ready) {
			this.wireNow(buildVlan(0, VLAN_LISTEN, vlanPortBody(proto === 'tcp' ? 0x01 : 0x02, port)));
		} else if (!options?.localLoopback) {
			this.vlanEnsure();
		}
		this.vlanChanged();
		return () => {
			if (localBinding) {
				localBinding.unbind();
				localBinding = null;
			}
			if (this.vlanListeners.get(key) !== onAccept) return;
			this.vlanListeners.delete(key);
			this.vlan.listeners = this.vlan.listeners.filter((l) => !(l.proto === proto && l.port === port));
			if (this.vlan.state === 'joined' && this.ws && this.ready) {
				this.wireNow(buildVlan(0, VLAN_UNLISTEN, vlanPortBody(proto === 'tcp' ? 0x01 : 0x02, port)));
			}
			this.vlanChanged();
		};
	}

	// ANNOUNCE a service over holyWisp 0xE6 (VLAN_ANNOUNCE 0x05); returns the WITHDRAW cleanup.
	vlanAnnounce(
		serviceId: number,
		proto: 'tcp' | 'udp',
		port: number,
		name: string,
		txt: Uint8Array = new Uint8Array(0),
	): () => void {
		const body = vlanAnnounceBody(serviceId, proto === 'tcp' ? 0x01 : 0x02, port, name, txt);
		if (this.vlan.state === 'joined' && this.ready) {
			this.wireNow(buildVlan(0, VLAN_ANNOUNCE, body));
		}
		return () => {
			if (this.vlan.state === 'joined' && this.ws && this.ready) {
				const withdrawBody = new Uint8Array(2);
				new DataView(withdrawBody.buffer).setUint16(0, serviceId & 0xffff, true);
				this.wireNow(buildVlan(0, VLAN_WITHDRAW, withdrawBody));
			}
		};
	}

	private vlanResetMembership(next: VlanAdapterState['state']): void {
		this.vlan.state = next;
		this.vlan.vip = 0;
		this.vlan.memberId = 0;
		this.vlan.members = [];
		this.vlanChanged();
	}

	private vlanSendJoin(): void {
		if (!this.vlanWanted || this.vlanJoinSent) return;
		if (!this.vlanActive) {
			this.vlan.state = 'unsupported';
			this.vlan.lastError = this.v2 ? 'the relay offers no virtual LAN' : 'the relay speaks Wisp v1 only';
			this.vlanChanged();
			return;
		}
		const opts = this.vlanOptions || {};
		this.vlan.room = opts.room ?? '';
		this.vlan.name = opts.name ?? 'vibeOS';
		this.vlan.relayUrl = this.url;
		this.vlan.state = 'connecting';
		this.vlanJoinSent = true;
		this.wireNow(buildVlan(0, VLAN_JOIN, vlanJoinBody(this.vlan.room, this.vlan.name, opts.clientKey ?? loadVlanClientKey())));
		this.vlanChanged();
	}

	private onVlanPacket(pkt: Uint8Array): void {
		const ev = parseVlan(pkt);
		if (!ev) return;
		const v = this.vlan;
		switch (ev.op) {
			case 'assign':
				v.state = 'joined';
				v.vip = ev.vip;
				v.memberId = ev.memberId;
				v.playerId = hex(ev.playerId);
				v.membersMax = ev.membersMax;
				v.members = [];
				v.lastError = '';
				// listeners do not survive a LEAVE or a reconnect: open them again on the new membership
				for (const l of v.listeners) this.wireNow(buildVlan(0, VLAN_LISTEN, vlanPortBody(l.proto === 'tcp' ? 0x01 : 0x02, l.port)));
				break;
			case 'refused':
				if (ev.refusedOp === VLAN_JOIN) {
					v.state = 'refused';
					this.vlanJoinSent = false;
				}
				v.lastError = vlanRefusedText(ev.reason);
				break;
			case 'peer':
				if (ev.memberId === v.memberId) {
					v.name = ev.name;
					break;
				}
				v.members = v.members.filter((m) => m.memberId !== ev.memberId);
				if (ev.joined) v.members.push({ memberId: ev.memberId, vip: ev.vip, name: ev.name, playerId: hex(ev.playerId) });
				break;
			case 'room':
				v.roomFlags = ev.flags;
				v.ownerMemberId = ev.ownerMemberId;
				break;
			case 'left':
				this.vlanJoinSent = false;
				v.state = 'left';
				v.vip = 0;
				v.members = [];
				v.lastError = ev.reason === 0x01 ? 'the same client key joined elsewhere' : ev.reason === 0x48 ? 'kicked by the room owner' : ev.reason === 0x02 ? 'the room was closed' : 'left the room';
				break;
			case 'accept':
				this.onVlanAccept(ev);
				return;
			default:
				return;
		}
		this.vlanChanged();
	}

	// a member connected to a port this page listens on: the relay opened stream ev.streamId
	private onVlanAccept(ev: { streamId: number; proto: number; srcVip: number; srcPort: number; dstVip: number; dstPort: number }): void {
		const kind: WinNetStreamKind = ev.proto === 0x02 ? 'udp' : 'tcp';
		const handler = this.vlanListeners.get(`${kind}:${ev.dstPort}`);
		const s = new MuxStream(this, ev.streamId, kind, dotted(ev.srcVip), ev.srcPort, this.initialCredit);
		s.established = true;
		this.armStream(s);
		this.streams.set(ev.streamId, s);
		this.st.streamsTotal++;
		if (!handler) {
			s.close();
			return;
		}
		handler(s, { srcVip: ev.srcVip, srcPort: ev.srcPort, dstPort: ev.dstPort });
	}

	stats(): WispMuxStats {
		return { ...this.st, streamsOpen: this.streams.size };
	}

	private encodeConnectPacket(s: MuxStream): Uint8Array {
		const name = new TextEncoder().encode(s.host);
		const pkt = new Uint8Array(8 + name.byteLength);
		const v = new DataView(pkt.buffer);
		pkt[0] = WISP_CONNECT;
		v.setUint32(1, s.id, true);
		pkt[5] = s.kind === 'tcp' ? 0x01 : 0x02;
		v.setUint16(6, s.port & 0xFFFF, true);
		pkt.set(name, 8);
		return pkt;
	}

	openStream(host: string, port: number, kind: WinNetStreamKind): WinNetStream {
		const id = this.nextId++;
		const s = new MuxStream(this, id, kind, host, port, this.initialCredit);
		this.st.streamsTotal++;
		// If a bounded reconnect backoff timer is active after an edge reload (code 1001/1006),
		// park new streams until the backoff timer fires instead of hammering the reloading edge.
		if (this.reconnectTimer !== null && kind === 'tcp') {
			this.recoverableStreams.push(s);
			return s;
		}
		this.ensureSocket();
		// without confirmation nothing tells an open stream from a pending one; UDP is never confirmed
		if (kind === 'udp' || (this.ready && !this.confirm)) s.established = true;
		if (this.ready) this.armStream(s);
		this.streams.set(id, s);
		this.wire(this.encodeConnectPacket(s));
		return s;
	}

	// the negotiated windows apply to streams opened before the handshake finished too
	private armStream(s: MuxStream): void {
		if (s.kind !== 'tcp') return;
		if (s.upLimit < 0 && this.uploadWindow > 0) s.upLimit = this.uploadWindow;
		if (s.rxGranted === 0 && this.creditWindow > 0) s.rxGranted = this.creditWindow;
	}

	sendData(s: MuxStream, data: Uint8Array): void {
		if (
			s.kind === 'tcp' &&
			s.sentTotalBytes === 0 &&
			s.rxRead === 0 &&
			!s.answered &&
			data.byteLength > 0 &&
			data.byteLength <= MAX_REPLAY_CLIENT_HELLO_BYTES &&
			data[0] === 0x16
		) {
			s.replayClientHello = data.slice();
		} else {
			s.replayClientHello = null;
		}
		s.sentTotalBytes += data.byteLength;
		this.st.bytesOut += data.byteLength;
		for (let off = 0; off < data.byteLength; off += MAX_DATA_PAYLOAD) {
			s.outQueue.push(data.subarray(off, Math.min(data.byteLength, off + MAX_DATA_PAYLOAD)));
		}
		s.outBytes += data.byteLength;
		this.flush(s);
	}

	// the relay's CONTINUE packets (or 0xE4 byte limit) are its own buffer, so DATA past them waits
	// here instead of being dropped; nothing else holds the guest back
	private flush(s: MuxStream): void {
		if (!this.ready && s.outQueue.length > 0) {
			if (s.stalledSince === 0) s.stalledSince = this.now();
			return;
		}
		const wasFull = s.outBytes >= WISP_SEND_BUFFER_LIMIT;
		while (s.outQueue.length > 0 && !s.closed) {
			let chunk = s.outQueue[0];
			if (s.kind === 'tcp') {
				if (s.upLimit >= 0) {
					const room = s.upLimit - s.upSent;
					if (room <= 0) break;
					if (chunk.byteLength > room) {
						s.outQueue[0] = chunk.subarray(room);
						chunk = chunk.subarray(0, room);
					} else {
						s.outQueue.shift();
					}
					s.upSent += chunk.byteLength;
				} else {
					if (s.credit <= 0) break;
					s.credit--;
					s.outQueue.shift();
				}
			} else {
				s.outQueue.shift();
			}
			s.outBytes -= chunk.byteLength;
			if (s.id >= 0x8000_0000 || this.isVlanHost(s.host)) {
				this.vlan.txBytes += chunk.byteLength;
				this.vlan.txPackets++;
			}
			const pkt = new Uint8Array(5 + chunk.byteLength);
			pkt[0] = WISP_DATA;
			new DataView(pkt.buffer).setUint32(1, s.id, true);
			pkt.set(chunk, 5);
			this.wire(pkt);
		}
		if (s.outQueue.length > 0) {
			if (s.stalledSince === 0) s.stalledSince = this.now();
		} else if (s.stalledSince !== 0) {
			this.st.sendStallMs += this.now() - s.stalledSince;
			s.stalledSince = 0;
		}
		s.drained(wasFull);
	}

	grantCredit(s: MuxStream): void {
		if (this.creditWindow <= 0 || s.kind !== 'tcp' || s.closed || !this.streams.has(s.id)) return;
		const limit = s.rxRead + this.creditWindow;
		if (limit - s.rxGranted < this.creditWindow / CREDIT_REGRANT_DIVISOR) return;
		s.rxGranted = limit;
		this.st.creditGrants++;
		this.wire(buildCredit(EXT_CREDIT, s.id, limit));
	}

	closeStream(s: MuxStream): void {
		const recIdx = this.recoverableStreams.indexOf(s);
		if (recIdx >= 0) this.recoverableStreams.splice(recIdx, 1);
		if (!this.streams.delete(s.id)) return;
		const pkt = new Uint8Array(6);
		pkt[0] = WISP_CLOSE;
		new DataView(pkt.buffer).setUint32(1, s.id, true);
		pkt[5] = WISP_CLOSE_VOLUNTARY;
		this.wire(pkt);
	}

	private wire(pkt: Uint8Array): void {
		if (this.ws && this.ready) {
			this.wireNow(pkt);
			return;
		}
		this.preOpen.push(pkt);
	}

	private wireNow(pkt: Uint8Array): void {
		if (!this.ws) return;
		try {
			this.ws.send(pkt);
			this.st.packetsOut++;
		} catch {
			// onclose fails the streams
		}
	}

	private clearHandshakeTimer(): void {
		if (this.handshakeTimer !== null) {
			clearTimeout(this.handshakeTimer);
			this.handshakeTimer = null;
		}
	}

	private becomeReady(): void {
		this.clearHandshakeTimer();
		this.reconnectAttempt = 0;
		if (this.reconnectTimer !== null) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
		this.ready = true;
		this.st.version = this.v2 ? 2 : 1;
		this.st.streamConfirm = this.confirm;
		this.st.downloadCredit = this.creditWindow > 0;
		this.st.uploadCredit = this.uploadWindow > 0;
		for (const s of this.streams.values()) {
			this.armStream(s);
			if (!this.confirm) s.markEstablished();
		}
		const q = this.preOpen.splice(0);
		for (const p of q) this.wireNow(p);
		for (const s of this.streams.values()) this.flush(s);
		for (const s of this.recoverableStreams.splice(0)) {
			if (s.closed) continue;
			s.id = this.nextId++;
			s.credit = this.initialCredit;
			s.upLimit = -1;
			s.upSent = 0;
			s.rxGranted = 0;
			this.streams.set(s.id, s);
			this.armStream(s);
			this.wireNow(this.encodeConnectPacket(s));
			if (!this.confirm) s.markEstablished();
			this.flush(s);
		}
		if (this.vlanWanted) this.vlanSendJoin();
	}

	private isStreamRecoverable(s: MuxStream): boolean {
		return (
			s.kind === 'tcp' &&
			!s.closed &&
			!s.answered &&
			s.rxRead === 0 &&
			(s.sentTotalBytes === 0 || s.replayClientHello !== null)
		);
	}

	private failSocket(ws: WebSocketLike, reason: number, logMessage?: string, closeCode = 0): void {
		if (this.ws !== ws) return;
		this.clearHandshakeTimer();
		const failedUrl = this.url;
		this.ws = null;
		this.ready = false;
		this.preOpen.length = 0;
		if (logMessage) console.warn(logMessage);
		if (this.fixedUrl === null) reportRelayFailure(failedUrl);

		const canRecover =
			reason === WISP_CLOSE_NETWORK &&
			(closeCode === 1001 || closeCode === 1006) &&
			(this.fixedUrl !== null || isRelayAvailable()) &&
			this.reconnectAttempt < this.reconnectDelaysMs.length;
		const recoveredNow: MuxStream[] = [];
		for (const s of this.streams.values()) {
			if (canRecover && this.isStreamRecoverable(s)) {
				s.established = false;
				s.upLimit = -1;
				s.upSent = 0;
				s.rxGranted = 0;
				s.credit = this.initialCredit;
				if (s.replayClientHello && s.outQueue.length === 0) {
					s.outQueue.push(s.replayClientHello.slice());
					s.outBytes = s.replayClientHello.byteLength;
				}
				recoveredNow.push(s);
			} else {
				s.markClosed(reason);
			}
		}
		this.streams.clear();
		if (canRecover && (recoveredNow.length > 0 || this.recoverableStreams.length > 0)) {
			for (const s of recoveredNow) {
				if (!this.recoverableStreams.includes(s)) this.recoverableStreams.push(s);
			}
			const delayMs = this.reconnectDelaysMs[this.reconnectAttempt++];
			if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
			const timer = setTimeout(() => {
				this.reconnectTimer = null;
				if (this.recoverableStreams.length > 0) this.ensureSocket();
			}, delayMs);
			(timer as unknown as { unref?: () => void }).unref?.();
			this.reconnectTimer = timer;
		} else {
			this.reconnectAttempt = 0;
			if (this.reconnectTimer !== null) {
				clearTimeout(this.reconnectTimer);
				this.reconnectTimer = null;
			}
			for (const s of this.recoverableStreams.splice(0)) s.markClosed(reason);
		}
		if (this.vlan.state !== 'off' && this.vlan.state !== 'released') {
			this.vlanJoinSent = false;
			this.vlan.lastError = reason === WISP_CLOSE_TIMEOUT ? 'relay handshake timed out' : 'relay connection closed';
			this.vlanResetMembership('down');
		}
		try {
			ws.close();
		} catch {
			// closing a socket that failed to open can throw
		}
	}

	private ensureSocket(): void {
		if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
		if (this.fixedUrl === null && !isRelayAvailable()) {
			this.ready = false;
			this.preOpen.length = 0;
			return;
		}
		const url = this.fixedUrl ?? getRelayUrl();
		const ws = this.offerV2 ? this.wsFactory(url, [WISP_V2_PROTOCOL]) : this.wsFactory(url);
		ws.binaryType = 'arraybuffer';
		this.ws = ws;
		this.url = url;
		this.ready = false;
		this.v2 = false;
		this.confirm = false;
		this.creditWindow = 0;
		this.uploadWindow = 0;
		this.vlanActive = false;
		this.vlanJoinSent = false;
		this.clearHandshakeTimer();
		if (this.handshakeTimeoutMs > 0) {
			this.handshakeTimer = setTimeout(() => {
				if (this.ws !== ws || this.ready) return;
				this.failSocket(
					ws,
					WISP_CLOSE_TIMEOUT,
					`[wispStream] relay handshake timed out after ${this.handshakeTimeoutMs}ms for ${url}`,
				);
			}, this.handshakeTimeoutMs);
		}
		const opened = (): void => {
			this.v2 = ws.protocol === WISP_V2_PROTOCOL;
			// v2: the relay's INFO comes first, and its stream-0 CONTINUE after ours ends the handshake
			if (!this.v2) this.becomeReady();
		};
		if (ws.readyState === 1) opened();
		ws.onopen = () => {
			if (this.ws !== ws || this.ready) return;
			opened();
		};
		ws.onmessage = (ev) => {
			if (this.ws !== ws) return;
			const d = ev.data;
			if (d instanceof ArrayBuffer) this.onPacket(new Uint8Array(d));
			else if (ArrayBuffer.isView(d)) this.onPacket(new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
		};
		ws.onerror = () => undefined;
		ws.onclose = (ev?: { code?: number }) => {
			const code = typeof ev?.code === 'number' ? ev.code : 0;
			const msg = !this.ready ? `[wispStream] relay closed before handshake completed for ${this.url}` : undefined;
			this.failSocket(ws, WISP_CLOSE_NETWORK, msg, code);
		};
	}

	// names back the relay's offer: UDP, stream confirmation, download credit, upload credit
	private onServerInfo(pkt: Uint8Array): void {
		const info = parseInfo(pkt);
		if (!info || !this.ws) return;
		if (info.major !== WISP_V2_MAJOR) {
			this.ws.close();
			return;
		}
		const empty = new Uint8Array(0);
		const exts: Array<readonly [number, Uint8Array]> = [];
		if (info.exts.has(EXT_UDP)) exts.push([EXT_UDP, empty]);
		if (info.exts.has(EXT_STREAM_CONFIRM)) {
			this.confirm = true;
			exts.push([EXT_STREAM_CONFIRM, empty]);
		}
		if (info.exts.has(EXT_CREDIT)) {
			this.creditWindow = this.wantCreditWindow;
			exts.push([EXT_CREDIT, le32(this.creditWindow)]);
		}
		const up = info.exts.get(EXT_UPLOAD_CREDIT);
		if (up && up.byteLength >= 4) {
			const window = new DataView(up.buffer, up.byteOffset, up.byteLength).getUint32(0, true);
			if (window > 0) {
				this.uploadWindow = window;
				exts.push([EXT_UPLOAD_CREDIT, empty]);
			}
		}
		const vl = info.exts.get(EXT_VLAN);
		// the vLAN needs both byte credits on the relay side; wispNet.ts names it back on the same terms
		if (vl && vl.byteLength >= 7 && vl[0] >= 1 && this.vlanOptions !== false && this.creditWindow > 0 && this.uploadWindow > 0) {
			exts.push([EXT_VLAN, new Uint8Array([1, vl[1] & VLAN_FLAG_UDP])]);
			this.vlanActive = true;
			this.vlan.prefix = vipFrom(vl, 2);
			this.vlan.prefixLen = vl[6];
		}
		this.wireNow(buildInfo(exts));
	}

	private onPacket(pkt: Uint8Array): void {
		if (pkt.byteLength < 5) return;
		this.st.packetsIn++;
		const v = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
		const type = pkt[0];
		const id = v.getUint32(1, true);
		if (type === WISP_INFO && this.v2 && id === 0) {
			this.onServerInfo(pkt);
			return;
		}
		if (type === EXT_VLAN && this.vlanActive) {
			this.onVlanPacket(pkt);
			return;
		}
		if (type === WISP_CONTINUE) {
			if (pkt.byteLength < 9) return;
			const credit = v.getUint32(5, true);
			if (id === 0) {
				this.initialCredit = Math.max(1, credit);
				if (!this.ready && this.v2) this.becomeReady();
				return;
			}
			const s = this.streams.get(id);
			if (!s) return;
			s.credit = credit;
			if (!s.established) this.noteAnswer(s);
			s.markEstablished();
			this.flush(s);
			return;
		}
		const s = this.streams.get(id);
		if (!s) return;
		if (type === WISP_DATA) {
			this.noteAnswer(s);
			s.markEstablished();
			const payload = pkt.slice(5);
			this.st.bytesIn += payload.byteLength;
			if (s.id >= 0x8000_0000 || this.isVlanHost(s.host)) {
				this.vlan.rxBytes += payload.byteLength;
				this.vlan.rxPackets++;
			}
			s.push(payload);
			return;
		}
		if (type === EXT_UPLOAD_CREDIT) {
			const limit = parseCreditLimit(pkt);
			if (limit !== null && limit > s.upLimit) {
				s.upLimit = limit;
				this.flush(s);
			}
			return;
		}
		if (type === WISP_CLOSE) {
			const reason = pkt.byteLength >= 6 ? pkt[5] : WISP_CLOSE_VOLUNTARY;
			if (reason === WISP_CLOSE_BLOCKED || (!s.established && reason !== WISP_CLOSE_VOLUNTARY)) {
				console.warn(
					`[wispStream] relay closed ${s.host}:${s.port} with reason 0x${reason.toString(16)} (${this.url})`,
				);
			}
			this.streams.delete(id);
			s.markClosed(reason);
		}
	}

	// a dotted quad inside the vLAN prefix: the relay routes it to a member, not the internet
	private isVlanHost(host: string): boolean {
		if (!this.vlanActive || this.vlan.prefixLen <= 0) return false;
		const p = host.split('.');
		if (p.length !== 4) return false;
		const ip = ((Number(p[0]) << 24) | (Number(p[1]) << 16) | (Number(p[2]) << 8) | Number(p[3])) >>> 0;
		const mask = this.vlan.prefixLen >= 32 ? 0xffff_ffff : (~((1 << (32 - this.vlan.prefixLen)) - 1)) >>> 0;
		return ((ip & mask) >>> 0) === ((this.vlan.prefix & mask) >>> 0);
	}

	private noteAnswer(s: MuxStream): void {
		if (s.answered) return;
		s.answered = true;
		const ms = this.now() - s.openedAt;
		this.st.relayLatencyMs = this.st.relayLatencyMs === 0 ? ms : this.st.relayLatencyMs * 0.8 + ms * 0.2;
	}
}

// an in-page TCP connection or UDP path between two guest sockets on 127.0.0.0/8 or the adapter
// address, so loopback servers and socketpair emulation (Python, libevent, Qt) work without a relay
class LoopbackStream implements WinNetStream {
	onReadable: (() => void) | null = null;
	closed = false;
	closeReason = 0;
	readonly established = true;
	readonly bufferedAmount = 0;
	peer: LoopbackStream | null = null;
	private readonly inQueue: Uint8Array[] = [];
	private inBytes = 0;
	private readonly readWaiters: Waiter[] = [];

	constructor(
		readonly kind: WinNetStreamKind,
		readonly host: string,
		readonly port: number,
	) {}

	get available(): number {
		return this.inBytes;
	}

	send(data: Uint8Array): void {
		if (this.closed || data.byteLength === 0 || !this.peer || this.peer.closed) return;
		this.peer.push(data.slice());
	}

	read(max: number, peek = false): Uint8Array | null {
		if (this.inQueue.length === 0 || max <= 0) return null;
		const want = Math.min(max, this.inBytes);
		const out = new Uint8Array(want);
		let filled = 0;
		let i = 0;
		while (filled < want) {
			const head = this.inQueue[i];
			const take = Math.min(want - filled, head.byteLength);
			out.set(head.subarray(0, take), filled);
			filled += take;
			if (peek) i++;
			else if (take === head.byteLength) this.inQueue.shift();
			else this.inQueue[0] = head.subarray(take);
		}
		if (!peek) this.inBytes -= want;
		return out;
	}

	waitReadable(timeoutMs = 0): Promise<void> {
		return waitOn(this.readWaiters, () => this.inQueue.length > 0 || this.closed, timeoutMs);
	}

	waitEstablished(): Promise<void> {
		return Promise.resolve();
	}

	waitWritable(): Promise<void> {
		return Promise.resolve();
	}

	push(data: Uint8Array): void {
		this.inQueue.push(data);
		this.inBytes += data.byteLength;
		wakeAll(this.readWaiters);
		this.onReadable?.();
	}

	markClosed(reason: number): void {
		if (this.closed) return;
		this.closed = true;
		this.closeReason = reason;
		wakeAll(this.readWaiters);
		this.onReadable?.();
	}

	close(): void {
		if (this.closed) return;
		this.markClosed(WISP_CLOSE_VOLUNTARY);
		this.peer?.markClosed(WISP_CLOSE_VOLUNTARY);
	}
}

// both ends of one loopback TCP connection: [the connecting side, the accepted side]
export function createLoopbackPair(clientHost: string, clientPort: number, serverHost: string, serverPort: number): [WinNetStream, WinNetStream] {
	const a = new LoopbackStream('tcp', serverHost, serverPort);
	const b = new LoopbackStream('tcp', clientHost, clientPort);
	a.peer = b;
	b.peer = a;
	return [a, b];
}

let sharedMux: WispMux | null = null;

// one relay connection for every HRT process in the page or worker; null outside a browser
// context so mock fetch-only transports in Node keep using the HTTP bridge. Headless callers
// that want raw TCP use createDefaultWinNetTransport() or tryCreateNodeTcpStreamOpener().
export function defaultWinNetStreamOpener(): WinNetStreamOpener | null {
	if (typeof WebSocket !== 'function' || typeof location === 'undefined') return null;
	return (host, port, kind) => hostMux().openStream(host, port, kind);
}

export function defaultHeadlessWinNetStreamOpener(): WinNetStreamOpener | null {
	return defaultWinNetStreamOpener() ?? tryCreateNodeTcpStreamOpener();
}

// the page's own vLAN identity is the stored client key with its last byte flipped, so a vibeDOS
// guest bridge (wispNet.ts, the stored key as is) and the page can both be members of one room:
// the relay replaces a member that joins again with the same key
function hostVlanKey(): Uint8Array {
	const k = loadVlanClientKey();
	if (k.some((b) => b !== 0)) k[15] ^= 0x01;
	return k;
}

function hostVlanName(): string {
	try {
		const stored = (globalThis as { localStorage?: Storage }).localStorage?.getItem('vibeos.vlan.name');
		if (stored) return stored;
	} catch {
		// storage blocked: the default name
	}
	return 'vibeOS';
}

function hostVlanRoom(): string {
	try {
		return (globalThis as { localStorage?: Storage }).localStorage?.getItem('vibeos.vlan.room') ?? '';
	} catch {
		return '';
	}
}

export function hostMux(): WispMux {
	if (sharedMux) return sharedMux;
	const mux = new WispMux(undefined, null, undefined, {
		vlan: { room: hostVlanRoom(), name: hostVlanName(), clientKey: hostVlanKey() },
		onVlanState: (s) => publishVlanState('host', s),
	});
	sharedMux = mux;
	registerVlanController({
		ensure: () => mux.vlanEnsure(),
		release: () => mux.vlanRelease(),
		renew: () => mux.vlanRenew(),
	});
	return mux;
}

// the main thread owns the page's relay link and its vLAN; a worker that loads this module keeps
// its own Winsock mux but must not answer vLAN control messages, or two joins with one key would
// replace each other
if (typeof WebSocket === 'function' && typeof location !== 'undefined' && typeof document !== 'undefined') {
	registerVlanController({
		ensure: () => hostMux().vlanEnsure(),
		release: () => hostMux().vlanRelease(),
		renew: () => hostMux().vlanRenew(),
	});
}

export function winNetStreamStats(): WispMuxStats | null {
	return sharedMux ? sharedMux.stats() : null;
}

export function wrapLoopbackConnectionAsWinNetStream(
	conn: LoopbackConnection,
	kind: WinNetStreamKind = 'tcp',
): WinNetStream {
	let onReadableCb: (() => void) | null = null;
	conn.onReadable = () => onReadableCb?.();
	return {
		kind,
		host: conn.remoteAddress,
		port: conn.remotePort,
		get available(): number {
			return conn.available;
		},
		get closed(): boolean {
			return conn.closed;
		},
		get closeReason(): number {
			return conn.closed ? WISP_CLOSE_VOLUNTARY : 0;
		},
		get established(): boolean {
			return true;
		},
		get bufferedAmount(): number {
			return 0;
		},
		send(data: Uint8Array): void {
			conn.send(data);
		},
		read(max: number, peek?: boolean): Uint8Array | null {
			return conn.read(max, peek);
		},
		waitReadable(timeoutMs?: number): Promise<void> {
			return conn.waitReadable(timeoutMs);
		},
		waitEstablished(): Promise<void> {
			return Promise.resolve();
		},
		waitWritable(): Promise<void> {
			return Promise.resolve();
		},
		close(): void {
			conn.close();
		},
		get onReadable(): (() => void) | null {
			return onReadableCb;
		},
		set onReadable(cb: (() => void) | null) {
			onReadableCb = cb;
			conn.onReadable = cb;
		},
	};
}
