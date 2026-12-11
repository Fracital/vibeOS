// TCP for the vibeDOS JVM over the Wisp relay. The JVM worker never yields to its event loop
// while the game runs, so it cannot receive WebSocket events. The page owns the sockets
// (JavaNetHost) and writes everything that arrives into a SharedArrayBuffer ring, which the worker
// (JavaNetClient) drains synchronously whenever Netty polls a channel. The worker sends opens,
// writes and closes to the page with postMessage, which needs no yield on the sending side.
//
// registerJavaNetNatives backs java.nio's SocketChannelImpl, SelectionKeyImpl and SocketAdaptor
// and the selector register path with these connections, so Netty's NioSocketChannel (and with it
// Minecraft's NetworkManager, server list pinger and Direct Connect) runs unchanged.

import type { JObject, JValue, JavaVm } from './jvm';

// ring layout (Int32Array view over the SAB): [0] write position, [1] read position, both byte
// counters that wrap at 2^32; the data area starts at byte 64
export const NET_RING_HEADER_BYTES = 64;
export const NET_RING_CAPACITY = 8 << 20;
export const NET_SAB_BYTES = NET_RING_HEADER_BYTES + NET_RING_CAPACITY;
const RECORD_HEADER = 12;

export const NET_EVENT_OPEN = 1;
export const NET_EVENT_DATA = 2;
export const NET_EVENT_CLOSED = 3;

export interface JavaNetMessage {
	type: 'net';
	op: 'open' | 'write' | 'close' | 'http';
	id: number;
	host?: string;
	port?: number;
	data?: ArrayBuffer;
	method?: string;
	url?: string;
	headers?: Array<[string, string]>;
}

export type JavaNetFetch = (url: string, init: RequestInit) => Promise<Response>;

const WISP_CONNECT = 0x01;
const WISP_DATA = 0x02;
const WISP_CLOSE = 0x04;

const WISP_CLOSE_REASONS: Readonly<Record<number, string>> = {
	0x02: 'closed by the server',
	0x03: 'network error',
	0x41: 'invalid connection info',
	0x42: 'host unreachable',
	0x43: 'connection timed out',
	0x44: 'connection refused',
	0x47: 'TCP data transfer error',
	0x48: 'destination blocked by the Wisp relay',
	0x49: 'throttled by the Wisp relay',
};

// ---------------------------------------------------------------------------------------------
// page side

interface HostConnection {
	ws: WebSocket | null;
	local: JavaNetLocalStream | null;
	open: boolean;
	pending: Uint8Array[];
	closed: boolean;
}

// an in-page server (for example a vibe-mc worker) that takes a connection without the relay
export interface JavaNetLocalStream {
	send(data: Uint8Array): void;
	close(): void;
	onData: ((data: Uint8Array) => void) | null;
	onClose: ((reason: string) => void) | null;
}

export type JavaNetLocalTarget = (host: string, port: number) => JavaNetLocalStream | null;

export class JavaNetHost {
	private readonly header: Int32Array;
	private readonly data: Uint8Array;
	private readonly conns = new Map<number, HostConnection>();
	// records that did not fit in the ring wait here until the worker drains it
	private readonly backlog: Uint8Array[] = [];
	private flushTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(
		readonly sab: SharedArrayBuffer,
		private readonly relayUrl: () => string,
		private readonly httpFetch: JavaNetFetch = (url, init) => fetch(url, init),
		private readonly localTarget: JavaNetLocalTarget | null = null
	) {
		this.header = new Int32Array(sab, 0, 2);
		this.data = new Uint8Array(sab, NET_RING_HEADER_BYTES, NET_RING_CAPACITY);
	}

	static createBuffer(): SharedArrayBuffer {
		return new SharedArrayBuffer(NET_SAB_BYTES);
	}

	handle(msg: JavaNetMessage): void {
		if (msg.op === 'open') this.open(msg.id, msg.host ?? '', msg.port ?? 0);
		else if (msg.op === 'write' && msg.data) this.write(msg.id, new Uint8Array(msg.data));
		else if (msg.op === 'close') this.close(msg.id);
		else if (msg.op === 'http') void this.http(msg);
	}

	// authlib's session server calls (joining an online-mode server) arrive here; the reply goes
	// back through the ring as DATA records followed by a CLOSED record holding the status
	private async http(msg: JavaNetMessage): Promise<void> {
		try {
			const res = await this.httpFetch(msg.url ?? '', {
				method: msg.method ?? 'GET',
				headers: msg.headers ?? [],
				body: msg.data && msg.method !== 'GET' ? new Uint8Array(msg.data) : undefined,
			});
			const body = new Uint8Array(await res.arrayBuffer());
			if (body.length > 0) this.emit(msg.id, NET_EVENT_DATA, body);
			this.emitClosed(msg.id, `HTTP ${res.status}`);
		} catch (err) {
			this.emitClosed(msg.id, `ERROR ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	dispose(): void {
		for (const id of [...this.conns.keys()]) this.close(id);
		if (this.flushTimer) clearTimeout(this.flushTimer);
	}

	private open(id: number, host: string, port: number): void {
		const local = this.localTarget?.(host, port) ?? null;
		if (local) {
			const conn: HostConnection = { ws: null, local, open: true, pending: [], closed: false };
			this.conns.set(id, conn);
			local.onData = (data) => {
				if (!conn.closed) this.emit(id, NET_EVENT_DATA, data);
			};
			local.onClose = (reason) => {
				if (conn.closed) return;
				conn.closed = true;
				this.conns.delete(id);
				this.emitClosed(id, reason);
			};
			this.emit(id, NET_EVENT_OPEN, new Uint8Array(0));
			return;
		}
		let ws: WebSocket;
		try {
			ws = new WebSocket(this.relayUrl());
		} catch (err) {
			this.emitClosed(id, `cannot open the Wisp relay: ${err instanceof Error ? err.message : String(err)}`);
			return;
		}
		ws.binaryType = 'arraybuffer';
		const conn: HostConnection = { ws, local: null, open: false, pending: [], closed: false };
		this.conns.set(id, conn);
		ws.onopen = () => {
			if (conn.closed) return;
			const hostBytes = new TextEncoder().encode(host);
			const frame = new Uint8Array(8 + hostBytes.length);
			const view = new DataView(frame.buffer);
			frame[0] = WISP_CONNECT;
			view.setUint32(1, 1, true);
			frame[5] = 0x01;
			view.setUint16(6, port, true);
			frame.set(hostBytes, 8);
			ws.send(frame);
			conn.open = true;
			for (const chunk of conn.pending) this.sendData(conn, chunk);
			conn.pending = [];
			// Wisp v1 has no connect acknowledgement: a refused connection arrives as CLOSE later
			this.emit(id, NET_EVENT_OPEN, new Uint8Array(0));
		};
		ws.onmessage = (ev) => {
			if (conn.closed || !(ev.data instanceof ArrayBuffer)) return;
			const frame = new Uint8Array(ev.data);
			if (frame.length < 5) return;
			const stream = new DataView(ev.data).getUint32(1, true);
			if (stream !== 1) return;
			if (frame[0] === WISP_DATA) {
				this.emit(id, NET_EVENT_DATA, frame.subarray(5));
			} else if (frame[0] === WISP_CLOSE) {
				const code = frame.length > 5 ? frame[5] : 0x01;
				conn.closed = true;
				this.conns.delete(id);
				try {
					ws.close();
				} catch {
					// already closing
				}
				this.emitClosed(id, WISP_CLOSE_REASONS[code] ?? `Wisp close reason 0x${code.toString(16)}`);
			}
		};
		ws.onerror = () => {
			if (conn.closed) return;
			conn.closed = true;
			this.conns.delete(id);
			this.emitClosed(id, `cannot reach the Wisp relay ${this.relayUrl()}`);
		};
		ws.onclose = () => {
			if (conn.closed) return;
			conn.closed = true;
			this.conns.delete(id);
			this.emitClosed(id, 'the Wisp relay closed the connection');
		};
	}

	private sendData(conn: HostConnection, chunk: Uint8Array): void {
		if (conn.local) {
			conn.local.send(chunk);
			return;
		}
		if (!conn.ws || conn.ws.readyState !== WebSocket.OPEN) return;
		const frame = new Uint8Array(5 + chunk.length);
		frame[0] = WISP_DATA;
		new DataView(frame.buffer).setUint32(1, 1, true);
		frame.set(chunk, 5);
		conn.ws.send(frame);
	}

	private write(id: number, chunk: Uint8Array): void {
		const conn = this.conns.get(id);
		if (!conn || conn.closed) return;
		if (!conn.open) conn.pending.push(chunk);
		else this.sendData(conn, chunk);
	}

	private close(id: number): void {
		const conn = this.conns.get(id);
		if (!conn) return;
		conn.closed = true;
		this.conns.delete(id);
		try {
			if (conn.local) {
				conn.local.close();
				return;
			}
			if (conn.ws && conn.ws.readyState === WebSocket.OPEN) {
				const frame = new Uint8Array(6);
				frame[0] = WISP_CLOSE;
				new DataView(frame.buffer).setUint32(1, 1, true);
				frame[5] = 0x02;
				conn.ws.send(frame);
			}
			conn.ws?.close();
		} catch {
			// already closing
		}
	}

	private emitClosed(id: number, reason: string): void {
		this.emit(id, NET_EVENT_CLOSED, new TextEncoder().encode(reason));
	}

	private emit(id: number, kind: number, payload: Uint8Array): void {
		// big reads are split so one record never needs more than a quarter of the ring
		const max = NET_RING_CAPACITY >> 2;
		for (let off = 0; off < payload.length || off === 0; off += max) {
			const part = payload.subarray(off, Math.min(payload.length, off + max));
			const rec = new Uint8Array(RECORD_HEADER + part.length);
			const view = new DataView(rec.buffer);
			view.setUint32(0, id, true);
			view.setUint32(4, kind, true);
			view.setUint32(8, part.length, true);
			rec.set(part, RECORD_HEADER);
			this.backlog.push(rec);
			if (payload.length === 0) break;
		}
		this.flush();
	}

	private flush(): void {
		while (this.backlog.length > 0) {
			const rec = this.backlog[0];
			const size = (rec.length + 3) & ~3;
			const w = Atomics.load(this.header, 0) >>> 0;
			const r = Atomics.load(this.header, 1) >>> 0;
			if (NET_RING_CAPACITY - ((w - r) >>> 0) < size) break;
			const at = w % NET_RING_CAPACITY;
			const first = Math.min(rec.length, NET_RING_CAPACITY - at);
			this.data.set(rec.subarray(0, first), at);
			if (first < rec.length) this.data.set(rec.subarray(first), 0);
			Atomics.store(this.header, 0, (w + size) | 0);
			this.backlog.shift();
		}
		if (this.backlog.length > 0 && !this.flushTimer) {
			this.flushTimer = setTimeout(() => {
				this.flushTimer = null;
				this.flush();
			}, 4);
		}
	}
}

// ---------------------------------------------------------------------------------------------
// worker side

interface ClientConnection {
	state: 'connecting' | 'open' | 'closed';
	chunks: Uint8Array[];
	offset: number;
	available: number;
	reason: string;
	host: string;
	port: number;
}

export class JavaNetClient {
	private readonly header: Int32Array;
	private readonly data: Uint8Array;
	private readonly conns = new Map<number, ClientConnection>();
	private nextId = 1;

	constructor(
		sab: SharedArrayBuffer,
		private readonly post: (msg: JavaNetMessage, transfer?: Transferable[]) => void
	) {
		this.header = new Int32Array(sab, 0, 2);
		this.data = new Uint8Array(sab, NET_RING_HEADER_BYTES, NET_RING_CAPACITY);
	}

	open(host: string, port: number): number {
		const id = this.nextId++;
		this.conns.set(id, { state: 'connecting', chunks: [], offset: 0, available: 0, reason: '', host, port });
		this.post({ type: 'net', op: 'open', id, host, port });
		return id;
	}

	conn(id: number): ClientConnection | undefined {
		return this.conns.get(id);
	}

	write(id: number, bytes: Uint8Array): void {
		const c = this.conns.get(id);
		if (!c || c.state === 'closed') return;
		const copy = bytes.slice();
		this.post({ type: 'net', op: 'write', id, data: copy.buffer }, [copy.buffer]);
	}

	close(id: number): void {
		const c = this.conns.get(id);
		if (!c) return;
		if (c.state !== 'closed') this.post({ type: 'net', op: 'close', id });
		this.conns.delete(id);
	}

	// a blocking HTTP request carried out by the page; pump runs the other guest threads meanwhile
	http(
		method: string,
		url: string,
		headers: Array<[string, string]>,
		body: Uint8Array | null,
		pump: () => void,
		timeoutMs = 20000
	): { status: number; body: Uint8Array; error?: string } {
		const id = this.nextId++;
		this.conns.set(id, { state: 'open', chunks: [], offset: 0, available: 0, reason: '', host: url, port: 0 });
		const data = body ? body.slice().buffer : undefined;
		this.post({ type: 'net', op: 'http', id, method, url, headers, data }, data ? [data] : []);
		const end = Date.now() + timeoutMs;
		let c = this.conns.get(id)!;
		while (c.state !== 'closed' && Date.now() < end) {
			pump();
			this.drain();
			c = this.conns.get(id)!;
		}
		this.conns.delete(id);
		const out = new Uint8Array(c.available);
		let n = 0;
		for (const chunk of c.chunks) {
			out.set(chunk, n);
			n += chunk.length;
		}
		if (c.state !== 'closed') return { status: 0, body: out, error: 'timed out' };
		const m = /^HTTP (\d+)$/.exec(c.reason);
		if (m) return { status: Number(m[1]), body: out };
		return { status: 0, body: out, error: c.reason.replace(/^ERROR /, '') };
	}

	// copies up to dst.length received bytes; 0 when nothing is waiting, -1 at end of stream
	read(id: number, dst: Uint8Array): number {
		this.drain();
		const c = this.conns.get(id);
		if (!c) return -1;
		if (c.available === 0) return c.state === 'closed' ? -1 : 0;
		let n = 0;
		while (n < dst.length && c.chunks.length > 0) {
			const head = c.chunks[0];
			const take = Math.min(dst.length - n, head.length - c.offset);
			dst.set(head.subarray(c.offset, c.offset + take), n);
			n += take;
			c.offset += take;
			if (c.offset >= head.length) {
				c.chunks.shift();
				c.offset = 0;
			}
		}
		c.available -= n;
		return n;
	}

	drain(): void {
		let r = Atomics.load(this.header, 1) >>> 0;
		const w = Atomics.load(this.header, 0) >>> 0;
		if (r === w) return;
		const hdr = new Uint8Array(RECORD_HEADER);
		while (r !== w) {
			this.copyOut(r, hdr);
			const view = new DataView(hdr.buffer);
			const id = view.getUint32(0, true);
			const kind = view.getUint32(4, true);
			const len = view.getUint32(8, true);
			const payload = new Uint8Array(len);
			this.copyOut((r + RECORD_HEADER) >>> 0, payload);
			r = (r + ((RECORD_HEADER + len + 3) & ~3)) >>> 0;
			const c = this.conns.get(id);
			if (!c) continue;
			if (kind === NET_EVENT_OPEN) {
				if (c.state === 'connecting') c.state = 'open';
			} else if (kind === NET_EVENT_DATA) {
				c.chunks.push(payload);
				c.available += len;
			} else if (kind === NET_EVENT_CLOSED) {
				c.state = 'closed';
				c.reason = new TextDecoder().decode(payload);
			}
		}
		Atomics.store(this.header, 1, r | 0);
	}

	private copyOut(pos: number, dst: Uint8Array): void {
		const at = pos % NET_RING_CAPACITY;
		const first = Math.min(dst.length, NET_RING_CAPACITY - at);
		dst.set(this.data.subarray(at, at + first), 0);
		if (first < dst.length) dst.set(this.data.subarray(0, dst.length - first), first);
	}
}

// ---------------------------------------------------------------------------------------------
// JVM natives

const OP_READ = 1;
const OP_WRITE = 4;
const OP_CONNECT = 8;

interface ChannelState {
	kind: 'wispSocket';
	id: number;
	connected: boolean;
	pending: boolean;
	open: boolean;
	blocking: boolean;
	inputShutdown: boolean;
	outputShutdown: boolean;
	key: JObject | null;
	socket: JObject | null;
	host: string;
	port: number;
}

interface KeyState {
	kind: 'wispKey';
	channel: JObject;
	selector: JObject;
	interest: number;
	valid: boolean;
}

export function registerJavaNetNatives(vm: JavaVm, net: JavaNetClient, log: (text: string) => void = () => {}): void {
	const reg = (cls: string, name: string, desc: string, fn: (a: JValue[]) => JValue | void) =>
		vm.registerNative(cls, name, desc, (a) => fn(a));
	const SC = 'sun/nio/ch/SocketChannelImpl';
	const KEY = 'sun/nio/ch/SelectionKeyImpl';
	const SA = 'sun/nio/ch/SocketAdaptor';
	const keysBySelector = new Map<JObject, Set<JObject>>();

	const chan = (v: JValue): ChannelState => {
		const nd = (v as JObject | null)?.nativeData as ChannelState | undefined;
		if (!nd || nd.kind !== 'wispSocket') throw vm.createThrowable('java/nio/channels/ClosedChannelException');
		return nd;
	};
	const key = (v: JValue): KeyState => (v as JObject).nativeData as KeyState;

	// resolves names without DNS: the relay connects by hostname, so the address only carries it
	const ipv4 = (host: string): number[] | null => {
		const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
		if (!m) return null;
		const parts = m.slice(1).map(Number);
		return parts.every((p) => p <= 255) ? parts : null;
	};
	const makeInetAddress = (host: string): JObject => {
		const bytes = ipv4(host) ?? (host === 'localhost' ? [127, 0, 0, 1] : [0, 0, 0, 0]);
		const arr = vm.createPrimitiveArray(8, 4);
		(arr.array as Int8Array).set(bytes.map((b) => (b << 24) >> 24));
		return vm.invokeStatic('java/net/InetAddress', 'getByAddress', '(Ljava/lang/String;[B)Ljava/net/InetAddress;', [
			vm.createString(host),
			arr,
		]) as JObject;
	};
	reg('java/net/InetAddress', 'getByName', '(Ljava/lang/String;)Ljava/net/InetAddress;', (a) => {
		const host = a[0] == null ? 'localhost' : vm.extractString(a[0]) || 'localhost';
		return makeInetAddress(host.replace(/^\[|\]$/g, ''));
	});
	reg('java/net/InetAddress', 'getAllByName', '(Ljava/lang/String;)[Ljava/net/InetAddress;', (a) => {
		const host = a[0] == null ? 'localhost' : vm.extractString(a[0]) || 'localhost';
		const out = vm.createObjectArray('java/net/InetAddress', 1);
		(out.array as JValue[])[0] = makeInetAddress(host.replace(/^\[|\]$/g, ''));
		return out;
	});
	reg('java/net/InetAddress', 'getLocalHost', '()Ljava/net/InetAddress;', () => makeInetAddress('localhost'));
	reg('java/net/InetAddress', 'getLoopbackAddress', '()Ljava/net/InetAddress;', () => makeInetAddress('localhost'));

	const socketAddress = (host: string, port: number): JObject =>
		vm.invokeStatic('java/net/InetSocketAddress', 'createUnresolved', '(Ljava/lang/String;I)Ljava/net/InetSocketAddress;', [
			vm.createString(host),
			port,
		]) as JObject;

	const openChannel = (provider: JValue): JObject => {
		const ch = vm.createObject(SC);
		const state: ChannelState = {
			kind: 'wispSocket',
			id: 0,
			connected: false,
			pending: false,
			open: true,
			blocking: true,
			inputShutdown: false,
			outputShutdown: false,
			key: null,
			socket: null,
			host: '',
			port: 0,
		};
		ch.nativeData = state;
		ch.fields.set('open:Z', 1);
		ch.fields.set('provider:Ljava/nio/channels/spi/SelectorProvider;', provider);
		return ch;
	};
	reg('sun/nio/ch/SelectorProviderImpl', 'openSocketChannel', '()Ljava/nio/channels/SocketChannel;', (a) => openChannel(a[0]));
	reg('sun/nio/ch/WindowsSelectorProvider', 'openSocketChannel', '()Ljava/nio/channels/SocketChannel;', (a) => openChannel(a[0]));
	reg('java/nio/channels/SocketChannel', 'open', '()Ljava/nio/channels/SocketChannel;', () => openChannel(null));

	reg(SC, 'configureBlocking', '(Z)Ljava/nio/channels/SelectableChannel;', (a) => {
		chan(a[0]).blocking = Number(a[1]) !== 0;
		return a[0];
	});
	reg(SC, 'isBlocking', '()Z', (a) => (chan(a[0]).blocking ? 1 : 0));
	reg(SC, 'blockingLock', '()Ljava/lang/Object;', (a) => a[0]);
	reg(SC, 'isOpen', '()Z', (a) => (chan(a[0]).open ? 1 : 0));
	reg(SC, 'validOps', '()I', () => OP_READ | OP_WRITE | OP_CONNECT);
	reg(SC, 'isRegistered', '()Z', (a) => (chan(a[0]).key ? 1 : 0));
	reg(SC, 'keyFor', '(Ljava/nio/channels/Selector;)Ljava/nio/channels/SelectionKey;', (a) => chan(a[0]).key);
	reg(SC, 'register', '(Ljava/nio/channels/Selector;ILjava/lang/Object;)Ljava/nio/channels/SelectionKey;', (a) => {
		const st = chan(a[0]);
		if (!st.open) throw vm.createThrowable('java/nio/channels/ClosedChannelException');
		const selector = a[1] as JObject;
		const k = vm.createObject(KEY);
		const ks: KeyState = { kind: 'wispKey', channel: a[0] as JObject, selector, interest: Number(a[2]) | 0, valid: true };
		k.nativeData = ks;
		k.fields.set('attachment:Ljava/lang/Object;', a[3] ?? null);
		st.key = k;
		let set = keysBySelector.get(selector);
		if (!set) keysBySelector.set(selector, (set = new Set()));
		set.add(k);
		return k;
	});
	reg(SC, 'isConnected', '()Z', (a) => {
		const st = chan(a[0]);
		return st.connected && st.open ? 1 : 0;
	});
	reg(SC, 'isConnectionPending', '()Z', (a) => (chan(a[0]).pending ? 1 : 0));
	reg(SC, 'connect', '(Ljava/net/SocketAddress;)Z', (a) => {
		const st = chan(a[0]);
		const addr = a[1] as JObject;
		const host = vm.extractString(vm.invokeVirtual('java/net/InetSocketAddress', 'getHostString', '()Ljava/lang/String;', [addr]));
		const port = Number(vm.invokeVirtual('java/net/InetSocketAddress', 'getPort', '()I', [addr])) | 0;
		st.host = host;
		st.port = port;
		st.id = net.open(host, port);
		st.pending = true;
		log(`[javaNet] connect ${host}:${port} as stream ${st.id}`);
		if (st.blocking) {
			// a blocking connect (plain java.net use) waits for the relay, pumping the other threads
			const end = Date.now() + 15000;
			while (Date.now() < end) {
				net.drain();
				const c = net.conn(st.id);
				if (!c || c.state !== 'connecting') break;
				vm.pumpCooperativeThreads();
			}
			return finishConnect(st) ? 1 : 0;
		}
		return 0;
	});
	const finishConnect = (st: ChannelState): boolean => {
		if (st.connected) return true;
		net.drain();
		const c = net.conn(st.id);
		if (!c || c.state === 'closed') {
			st.pending = false;
			throw vm.createThrowable('java/net/ConnectException', `${st.host}:${st.port}: ${c?.reason || 'connection failed'}`);
		}
		if (c.state === 'connecting') return false;
		st.pending = false;
		st.connected = true;
		return true;
	};
	reg(SC, 'finishConnect', '()Z', (a) => (finishConnect(chan(a[0])) ? 1 : 0));

	const readInto = (st: ChannelState, bb: JObject): number => {
		if (!st.connected) throw vm.createThrowable('java/nio/channels/NotYetConnectedException');
		if (st.inputShutdown) return -1;
		const pos = Number(bb.fields.get('position:I') ?? 0);
		const lim = Number(bb.fields.get('limit:I') ?? 0);
		const room = lim - pos;
		if (room <= 0) return 0;
		const hb = bb.fields.get('hb:[B') as JObject | null | undefined;
		if (hb?.array instanceof Int8Array) {
			const off = Number(bb.fields.get('offset:I') ?? 0);
			const dst = new Uint8Array(hb.array.buffer, hb.array.byteOffset + off + pos, room);
			const n = net.read(st.id, dst);
			if (n > 0) bb.fields.set('position:I', pos + n);
			return n;
		}
		const tmp = new Uint8Array(Math.min(room, 1 << 16));
		const n = net.read(st.id, tmp);
		if (n <= 0) return n;
		const arr = vm.createPrimitiveArray(8, n);
		(arr.array as Int8Array).set(new Int8Array(tmp.buffer, 0, n));
		vm.invokeVirtual('java/nio/ByteBuffer', 'put', '([BII)Ljava/nio/ByteBuffer;', [bb, arr, 0, n]);
		return n;
	};
	const writeFrom = (st: ChannelState, bb: JObject): number => {
		if (!st.connected) throw vm.createThrowable('java/nio/channels/NotYetConnectedException');
		if (st.outputShutdown) throw vm.createThrowable('java/nio/channels/ClosedChannelException');
		const pos = Number(bb.fields.get('position:I') ?? 0);
		const lim = Number(bb.fields.get('limit:I') ?? 0);
		const len = lim - pos;
		if (len <= 0) return 0;
		const hb = bb.fields.get('hb:[B') as JObject | null | undefined;
		if (hb?.array instanceof Int8Array) {
			const off = Number(bb.fields.get('offset:I') ?? 0);
			net.write(st.id, new Uint8Array(hb.array.buffer, hb.array.byteOffset + off + pos, len));
			bb.fields.set('position:I', lim);
			return len;
		}
		const arr = vm.createPrimitiveArray(8, len);
		vm.invokeVirtual('java/nio/ByteBuffer', 'get', '([BII)Ljava/nio/ByteBuffer;', [bb, arr, 0, len]);
		const src = arr.array as Int8Array;
		net.write(st.id, new Uint8Array(src.buffer, src.byteOffset, len));
		return len;
	};
	reg(SC, 'read', '(Ljava/nio/ByteBuffer;)I', (a) => readInto(chan(a[0]), a[1] as JObject));
	reg(SC, 'read', '([Ljava/nio/ByteBuffer;II)J', (a) => {
		const st = chan(a[0]);
		const bufs = (a[1] as JObject).array as JValue[];
		let total = 0;
		for (let i = Number(a[2]); i < Number(a[2]) + Number(a[3]); i++) {
			const n = readInto(st, bufs[i] as JObject);
			if (n < 0) return BigInt(total > 0 ? total : -1);
			total += n;
			if (n === 0) break;
		}
		return BigInt(total);
	});
	reg(SC, 'write', '(Ljava/nio/ByteBuffer;)I', (a) => writeFrom(chan(a[0]), a[1] as JObject));
	reg(SC, 'write', '([Ljava/nio/ByteBuffer;II)J', (a) => {
		const st = chan(a[0]);
		const bufs = (a[1] as JObject).array as JValue[];
		let total = 0;
		for (let i = Number(a[2]); i < Number(a[2]) + Number(a[3]); i++) total += writeFrom(st, bufs[i] as JObject);
		return BigInt(total);
	});
	const closeChannel = (st: ChannelState): void => {
		if (!st.open) return;
		st.open = false;
		st.connected = false;
		if (st.id) net.close(st.id);
		if (st.key) {
			key(st.key).valid = false;
			keysBySelector.get(key(st.key).selector)?.delete(st.key);
		}
		log(`[javaNet] close stream ${st.id} (${st.host}:${st.port})`);
	};
	reg(SC, 'close', '()V', (a) => {
		closeChannel(chan(a[0]));
		(a[0] as JObject).fields.set('open:Z', 0);
	});
	reg(SC, 'implCloseSelectableChannel', '()V', (a) => closeChannel(chan(a[0])));
	reg(SC, 'shutdownInput', '()Ljava/nio/channels/SocketChannel;', (a) => {
		chan(a[0]).inputShutdown = true;
		return a[0];
	});
	reg(SC, 'shutdownOutput', '()Ljava/nio/channels/SocketChannel;', (a) => {
		chan(a[0]).outputShutdown = true;
		return a[0];
	});
	reg(SC, 'bind', '(Ljava/net/SocketAddress;)Ljava/nio/channels/SocketChannel;', (a) => a[0]);
	reg(SC, 'getRemoteAddress', '()Ljava/net/SocketAddress;', (a) => {
		const st = chan(a[0]);
		return st.host ? socketAddress(st.host, st.port) : null;
	});
	reg(SC, 'getLocalAddress', '()Ljava/net/SocketAddress;', () => socketAddress('localhost', 0));
	reg(SC, 'socket', '()Ljava/net/Socket;', (a) => {
		const st = chan(a[0]);
		if (!st.socket) {
			st.socket = vm.createObject(SA);
			st.socket.nativeData = { kind: 'wispAdaptor', channel: a[0] };
			st.socket.fields.set('sc:Lsun/nio/ch/SocketChannelImpl;', a[0]);
		}
		return st.socket;
	});

	// socket options have no meaning over the relay; Netty's config still reads and writes them
	const options = new Map<string, JValue>([
		['getTcpNoDelay', 1],
		['getKeepAlive', 0],
		['getReuseAddress', 0],
		['getSoLinger', -1],
		['getSoTimeout', 0],
		['getTrafficClass', 0],
		['getSendBufferSize', 65536],
		['getReceiveBufferSize', 65536],
		['getOOBInline', 0],
	]);
	for (const [name, value] of options) vm.registerNative(SA, name, '*', () => value);
	for (const name of [
		'setTcpNoDelay',
		'setKeepAlive',
		'setReuseAddress',
		'setSoLinger',
		'setSoTimeout',
		'setTrafficClass',
		'setSendBufferSize',
		'setReceiveBufferSize',
		'setOOBInline',
		'setPerformancePreferences',
	]) {
		vm.registerNative(SA, name, '*', () => undefined);
	}
	const adaptorChannel = (v: JValue): ChannelState =>
		chan(((v as JObject).nativeData as { channel: JObject }).channel);
	reg(SA, 'getChannel', '()Ljava/nio/channels/SocketChannel;', (a) => ((a[0] as JObject).nativeData as { channel: JObject }).channel);
	reg(SA, 'isInputShutdown', '()Z', (a) => (adaptorChannel(a[0]).inputShutdown ? 1 : 0));
	reg(SA, 'isOutputShutdown', '()Z', (a) => (adaptorChannel(a[0]).outputShutdown ? 1 : 0));
	reg(SA, 'isConnected', '()Z', (a) => (adaptorChannel(a[0]).connected ? 1 : 0));
	reg(SA, 'isClosed', '()Z', (a) => (adaptorChannel(a[0]).open ? 0 : 1));
	reg(SA, 'isBound', '()Z', () => 1);
	reg(SA, 'getPort', '()I', (a) => adaptorChannel(a[0]).port);
	reg(SA, 'getLocalPort', '()I', () => 0);
	reg(SA, 'getInetAddress', '()Ljava/net/InetAddress;', (a) => makeInetAddress(adaptorChannel(a[0]).host || 'localhost'));
	reg(SA, 'getLocalAddress', '()Ljava/net/InetAddress;', () => makeInetAddress('localhost'));
	reg(SA, 'getRemoteSocketAddress', '()Ljava/net/SocketAddress;', (a) => {
		const st = adaptorChannel(a[0]);
		return st.host ? socketAddress(st.host, st.port) : null;
	});
	reg(SA, 'getLocalSocketAddress', '()Ljava/net/SocketAddress;', () => socketAddress('localhost', 0));
	reg(SA, 'shutdownInput', '()V', (a) => {
		adaptorChannel(a[0]).inputShutdown = true;
	});
	reg(SA, 'shutdownOutput', '()V', (a) => {
		adaptorChannel(a[0]).outputShutdown = true;
	});
	reg(SA, 'close', '()V', (a) => closeChannel(adaptorChannel(a[0])));

	reg(KEY, 'interestOps', '()I', (a) => key(a[0]).interest);
	reg(KEY, 'interestOps', '(I)Ljava/nio/channels/SelectionKey;', (a) => {
		const ks = key(a[0]);
		if (!ks.valid) throw vm.createThrowable('java/nio/channels/CancelledKeyException');
		ks.interest = Number(a[1]) | 0;
		return a[0];
	});
	reg(KEY, 'nioInterestOps', '()I', (a) => key(a[0]).interest);
	reg(KEY, 'readyOps', '()I', (a) => readyOps(a[0] as JObject));
	reg(KEY, 'nioReadyOps', '()I', (a) => readyOps(a[0] as JObject));
	reg(KEY, 'isValid', '()Z', (a) => (key(a[0]).valid ? 1 : 0));
	reg(KEY, 'cancel', '()V', (a) => {
		const ks = key(a[0]);
		ks.valid = false;
		keysBySelector.get(ks.selector)?.delete(a[0] as JObject);
	});
	reg(KEY, 'channel', '()Ljava/nio/channels/SelectableChannel;', (a) => key(a[0]).channel);
	reg(KEY, 'selector', '()Ljava/nio/channels/Selector;', (a) => key(a[0]).selector);

	const readyOps = (k: JObject): number => {
		const ks = key(k);
		if (!ks.valid) return 0;
		const st = ks.channel.nativeData as ChannelState;
		const c = st.id ? net.conn(st.id) : undefined;
		let ready = 0;
		if (st.pending && c && c.state !== 'connecting') ready |= OP_CONNECT;
		if (st.connected && c && (c.available > 0 || c.state === 'closed')) ready |= OP_READ;
		if (st.connected) ready |= OP_WRITE;
		return ready & ks.interest;
	};

	// authlib talks to Mojang's session server (joining an online-mode server, skin lookups) over
	// HttpURLConnection; the page runs the request through the relay-backed fetch instead
	const authHttp = (method: string, urlObj: JValue, body: string | null, contentType: string | null): JObject => {
		const url = vm.extractString(vm.invokeVirtual('java/net/URL', 'toExternalForm', '()Ljava/lang/String;', [urlObj]));
		const headers: Array<[string, string]> = contentType ? [['Content-Type', contentType]] : [];
		const res = net.http(method, url, headers, body == null ? null : new TextEncoder().encode(body), () => vm.pumpCooperativeThreads());
		log(`[javaNet] ${method} ${url} -> ${res.status || res.error}`);
		if (res.status === 0) throw vm.createThrowable('java/io/IOException', `${url}: ${res.error ?? 'request failed'}`);
		return vm.createString(new TextDecoder().decode(res.body));
	};
	reg('com/mojang/authlib/HttpAuthenticationService', 'performPostRequest', '(Ljava/net/URL;Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;', (a) =>
		authHttp('POST', a[1], vm.extractString(a[2]), vm.extractString(a[3]))
	);
	reg('com/mojang/authlib/HttpAuthenticationService', 'performGetRequest', '(Ljava/net/URL;)Ljava/lang/String;', (a) =>
		authHttp('GET', a[1], null, null)
	);

	// after each event loop drain, hand ready channels to Netty exactly as its select loop would
	vm.executorStepHook = (exec) => {
		if (!vm.isAssignableFrom('io/netty/channel/nio/NioEventLoop', exec.cls)) return;
		const selector = exec.fields.get('unwrappedSelector:Ljava/nio/channels/Selector;') as JObject | null | undefined;
		const keys = selector ? keysBySelector.get(selector) : undefined;
		if (!keys || keys.size === 0) return;
		net.drain();
		for (const k of [...keys]) {
			if (readyOps(k) === 0) continue;
			const attachment = k.fields.get('attachment:Ljava/lang/Object;') as JObject | null | undefined;
			if (!attachment) continue;
			vm.invokeSpecial(
				'io/netty/channel/nio/NioEventLoop',
				'processSelectedKey',
				'(Ljava/nio/channels/SelectionKey;Lio/netty/channel/nio/AbstractNioChannel;)V',
				[exec, k, attachment]
			);
		}
	};

	// threads the stock pump table skips: Direct Connect's "Server Connector" (bkr$1 in the
	// 1.12.2 client, a Thread subclass) and ThreadPoolExecutor workers, which run the server
	// list pings. Anything else stays parked, since unknown threads (the LAN detector) loop forever.
	vm.threadStartHook = (_threadObj, target) => {
		const name = target.cls.name;
		if (name === 'bkr$1') {
			let ran = false;
			return () => {
				if (ran) return false;
				ran = true;
				vm.invokeVirtual(name, 'run', '()V', [target]);
				return false;
			};
		}
		if (name === 'java/util/concurrent/ThreadPoolExecutor$Worker') {
			const pool = target.fields.get('this$0:Ljava/util/concurrent/ThreadPoolExecutor;') as JObject | null | undefined;
			const queue = pool?.fields.get('workQueue:Ljava/util/concurrent/BlockingQueue;') as JObject | null | undefined;
			return () => {
				const first = target.fields.get('firstTask:Ljava/lang/Runnable;') as JObject | null | undefined;
				let task: JObject | null | undefined = first;
				if (first) target.fields.set('firstTask:Ljava/lang/Runnable;', null);
				else if (queue) task = vm.invokeVirtual(queue.cls.name, 'poll', '()Ljava/lang/Object;', [queue]) as JObject | null;
				if (task) vm.invokeVirtual(task.cls.name, 'run', '()V', [task]);
				return true;
			};
		}
		return null;
	};
}
