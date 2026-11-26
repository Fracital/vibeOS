// xfce4-session/ice-layer.c f6e8535b; libICE 1.1.2 and libSM 1.2.6
// process.c, ICEproto.h, SMproto.h and SMlibint.h (see XSMP.LICENSE).
// The virtual kernel supplies streams and ICE authority entries. Only
// ICE/XSMP 1.0 and MIT-MAGIC-COOKIE-1 are supported, as in libSM.
// X11/Wayland I/O watches and native socket allocation are not ported.
import { SmLayer } from './sm-layer.ts';
import type { ClientMessage, XfsmClient } from './xfsm-client.ts';
import type { SmProp } from './xfsm-properties.ts';
import { writeAuthEntries, type IceAuthFileEntry } from './iceauth-file.ts';

export interface IceStream {
	send(bytes: Uint8Array): void;
	close(): void;
	onData(callback: (bytes: Uint8Array) => void): () => void;
	onClose(callback: () => void): () => void;
}
export interface IceListener {
	listen(path: string, accept: (stream: IceStream, hostname: string) => void): () => void;
}
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const pad = (n: number, alignment: number): number => Math.ceil(n / alignment) * alignment;
const concat = (...arrays: Uint8Array[]): Uint8Array => {
	const result = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
	let offset = 0;
	for (const a of arrays) { result.set(a, offset); offset += a.length; }
	return result;
};
const word = (value: number): Uint8Array => {
	const bytes = new Uint8Array(4);
	new DataView(bytes.buffer).setUint32(0, value, true);
	return bytes;
};
const count = (value: number): Uint8Array => concat(word(value), word(0));
const array8 = (bytes: Uint8Array): Uint8Array => concat(word(bytes.length), bytes, new Uint8Array(pad(bytes.length + 4, 8) - bytes.length - 4));
const string = (value: string): Uint8Array => {
	const bytes = encoder.encode(value);
	const result = new Uint8Array(pad(2 + bytes.length, 4));
	new DataView(result.buffer).setUint16(0, bytes.length, true);
	result.set(bytes, 2);
	return result;
};
const properties = (props: SmProp[]): Uint8Array => concat(count(props.length), ...props.map(prop =>
	concat(array8(encoder.encode(prop.name)), array8(encoder.encode(prop.type)), count(prop.vals.length), ...prop.vals.map(array8))
));
const frame = (major: number, minor: number, d0 = 0, d1 = 0, body: Uint8Array = new Uint8Array()): Uint8Array => {
	const out = new Uint8Array(8 + pad(body.length, 8));
	out.set([major, minor, d0, d1]);
	new DataView(out.buffer).setUint32(4, (out.length - 8) / 8, true);
	out.set(body, 8);
	return out;
};

class Reader {
	private offset = 0;
	private readonly bytes: Uint8Array;
	private readonly view: DataView;
	private readonly little: boolean;
	constructor(bytes: Uint8Array, little: boolean) {
		this.bytes = bytes;
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		this.little = little;
	}
	private take(n: number): Uint8Array {
		if (n < 0 || this.offset + n > this.bytes.length) throw new Error('Truncated ICE message');
		const result = this.bytes.subarray(this.offset, this.offset + n);
		this.offset += n;
		return result;
	}
	u16(): number { const v = this.view.getUint16(this.offset, this.little); this.take(2); return v; }
	u32(): number { const v = this.view.getUint32(this.offset, this.little); this.take(4); return v; }
	string(): string {
		const n = this.u16();
		const value = decoder.decode(this.take(n));
		this.take(pad(n + 2, 4) - n - 2);
		return value;
	}
	array8(): Uint8Array {
		const n = this.u32();
		const value = this.take(n).slice();
		this.take(pad(n + 4, 8) - n - 4);
		return value;
	}
	count(): number {
		const n = this.u32();
		this.take(4);
		if (n > (this.bytes.length - this.offset) / 8) throw new Error('Invalid ICE list count');
		return n;
	}
	props(): SmProp[] {
		const props: SmProp[] = [];
		const n = this.count();
		for (let i = 0; i < n; i++) {
			const name = decoder.decode(this.array8());
			const type = decoder.decode(this.array8());
			const m = this.count();
			const vals = [];
			for (let j = 0; j < m; j++) vals.push(this.array8());
			props.push({ name, type, vals });
		}
		return props;
	}
	names(): string[] {
		const names: string[] = [];
		const n = this.count();
		for (let i = 0; i < n; i++) names.push(decoder.decode(this.array8()));
		return names;
	}
}

type State = 'byte-order' | 'connection' | 'connection-auth' | 'protocol' | 'protocol-auth' | 'xsmp' | 'closed';
const MAX_MESSAGE = 16 * 1024 * 1024;
const AUTH_TIMEOUT = 10000;
const vendor = concat(string('XFCE'), string('vibeOS'));

export class IceConnection {
	private state: State = 'byte-order';
	private little = true;
	private buffer: Uint8Array = new Uint8Array();
	private sequence = 0;
	private processing = false;
	private peerOpcode = 0;
	private versionIndex = 0;
	private client?: XfsmClient;
	private readonly stream: IceStream;
	private readonly sm: SmLayer;
	private readonly cookie: Uint8Array;
	private readonly hostname: string;
	private readonly offData: () => void;
	private readonly offClose: () => void;
	private readonly onClosed?: () => void;
	private readonly reportIOError?: (message: string) => void;
	private timer?: ReturnType<typeof setTimeout>;

	constructor(stream: IceStream, sm: SmLayer, hostname: string, cookie: Uint8Array, onClosed?: () => void, reportIOError?: (message: string) => void) {
		if (cookie.length !== 16) throw new Error('ICE requires a 16-byte magic cookie');
		this.stream = stream;
		this.sm = sm;
		this.hostname = hostname;
		this.cookie = cookie.slice();
		this.onClosed = onClosed;
		this.reportIOError = reportIOError;
		this.offData = stream.onData(bytes => this.receive(bytes));
		this.offClose = stream.onClose(() => this.close(false));
		this.timer = setTimeout(() => this.close(), AUTH_TIMEOUT);
		stream.send(frame(0, 1, 0));
	}

	private receive(bytes: Uint8Array): void {
		if (this.state === 'closed') return;
		try {
			if (this.buffer.length + bytes.length > MAX_MESSAGE + 8) throw new Error('ICE message exceeds limit');
			this.buffer = concat(this.buffer, bytes);
			if(this.processing)return;
			while (this.buffer.length >= 8) {
				const head = this.buffer;
				if (this.state === 'byte-order') {
					if (head[0] !== 0 || head[1] !== 1 || head[2] > 1) throw new Error('Expected ICE byte order');
					this.little = head[2] === 0;
				}
				const length = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(4, this.little) * 8;
				if (length > MAX_MESSAGE) throw new Error('ICE message exceeds limit');
				if (head.length < 8 + length) break;
				const message = head.subarray(0, 8 + length);
				this.buffer = head.slice(message.length);
				this.sequence++;
				const pending=this.dispatch(message);
				if(pending){
					this.processing=true;
					void pending.then(()=>{
						this.processing=false;
						this.receive(new Uint8Array());
					},error=>{
						this.processing=false;
						this.fail(error);
					});
					return;
				}
				if ((this.state as State) === 'closed') break;
			}
		} catch (error) {
			this.fail(error);
		}
	}

	private fail(error:unknown):void{
		try { this.reportIOError?.('ICE I/O error on connection: ' + (error instanceof Error ? error.message : String(error))); }
		finally { this.close(); }
	}

	private setup(message: Uint8Array, protocol: boolean): void {
		if (message.length < 16) throw new Error('Short ICE setup');
		const r = new Reader(message.subarray(16), this.little);
		if (protocol) {
			if (r.string() !== 'XSMP' || message[2] === 0 || message[3] > 1) throw new Error('Unsupported ICE protocol');
			this.peerOpcode = message[2];
		} else if (message[8] > 1) throw new Error('Invalid ICE authentication flag');
		r.string(); // vendor
		r.string(); // release
		const authCount = message[protocol ? 9 : 3];
		const versionCount = message[protocol ? 8 : 2];
		let authIndex = -1;
		for (let i = 0; i < authCount; i++)
			if (r.string() === 'MIT-MAGIC-COOKIE-1' && authIndex === -1) authIndex = i;
		this.versionIndex = -1;
		for (let i = 0; i < versionCount; i++) {
			const major = r.u16(), minor = r.u16();
			if (major === 1 && minor === 0 && this.versionIndex === -1) this.versionIndex = i;
		}
		if (authIndex === -1 || this.versionIndex === -1) throw new Error('No supported ICE authentication or version');
		this.state = protocol ? 'protocol-auth' : 'connection-auth';
		this.stream.send(frame(0, 3, authIndex, 0, new Uint8Array(8)));
	}

	private authReply(message: Uint8Array): void {
		if (message.length < 16) throw new Error('Short ICE auth reply');
		const n = new DataView(message.buffer, message.byteOffset, message.byteLength).getUint16(8, this.little);
		if (n !== this.cookie.length || message.length !== 16 + pad(n, 8)) throw new Error('Invalid ICE cookie length');
		let diff = 0;
		for (let i = 0; i < n; i++) diff |= message[16 + i] ^ this.cookie[i];
		if (diff !== 0) throw new Error('ICE authentication rejected');
		if (this.state === 'connection-auth') {
			this.state = 'protocol';
			this.stream.send(frame(0, 6, this.versionIndex, 0, vendor));
		} else {
			this.client = this.sm.newClient({ send: msg => this.send(msg), close: () => this.close() });
			this.state = 'xsmp';
			clearTimeout(this.timer);
			this.stream.send(frame(0, 8, this.versionIndex, 1, vendor));
		}
	}

	private dispatch(message: Uint8Array): void | Promise<void> {
		const [major, minor, d0] = message;
		const body = message.subarray(8);
		if (major === 0) {
			if (this.state === 'byte-order' && minor === 1 && !body.length) { this.state = 'connection'; return; }
			if (this.state === 'connection' && minor === 2) { this.setup(message, false); return; }
			if (this.state === 'protocol' && minor === 7) { this.setup(message, true); return; }
			if ((this.state === 'connection-auth' || this.state === 'protocol-auth') && minor === 4) { this.authReply(message); return; }
			if (this.state === 'xsmp' && minor === 9 && !body.length) { this.stream.send(frame(0, 10)); return; }
			if (this.state === 'xsmp' && minor === 11 && !body.length) { this.stream.send(frame(0, 12)); return; }
			throw new Error('Unexpected ICE message');
		}
		if (this.state !== 'xsmp' || major !== this.peerOpcode || !this.client) throw new Error('Unexpected XSMP message');
		const client = this.client;
		const reader = new Reader(body, this.little);
		if (!client.id && minor !== 1) throw new Error('XSMP registration required');
		const fixed = (n: number): void => { if (body.length !== n) throw new Error('Invalid XSMP message length'); };
		switch (minor) {
			case 1: {
				const id = decoder.decode(reader.array8());
				if (!this.sm.registerClient(client, this.hostname, id || undefined)) {
					// IceBadValue for a stale ID, allowing libSM to retry without it.
					const extra = concat(Uint8Array.of(1, 0, 0, 0), word(this.sequence), word(8), word(body.length), body);
					this.stream.send(frame(1, 0, 3, 128, extra));
				}
				return;
			}
			case 4:
				fixed(8);
				if (body[0] > 2 || body[1] > 1 || body[2] > 2 || body[3] > 1 || body[4] > 1) throw new Error('Invalid XSMP save request');
				this.sm.saveYourselfRequest(client, { saveType: body[0], shutdown: !!body[1], interactStyle: body[2], fast: !!body[3] }, !!body[4]);
				return;
			case 5: fixed(0); if (d0 > 1) throw new Error('Invalid XSMP dialog type'); this.sm.interactRequest(client, d0); return;
			case 7: fixed(0); if (d0 > 1) throw new Error('Invalid XSMP cancel flag'); this.sm.interactDone(client, !!d0); return;
			case 8: fixed(0); if (d0 > 1) throw new Error('Invalid XSMP success flag'); this.sm.saveYourselfDone(client, !!d0); return;
			case 11: reader.names(); this.sm.closeConnection(client); return;
			case 12: return this.sm.setProperties(client, reader.props());
			case 13: this.sm.deleteProperties(client, reader.names()); return;
			case 14: fixed(0); this.sm.getProperties(client); return;
			case 16: fixed(0); this.sm.saveYourselfPhase2Request(client); return;
			default: throw new Error('Unsupported XSMP opcode');
		}
	}

	private send(message: ClientMessage): void {
		if (this.state !== 'xsmp') return;
		switch (message.type) {
			case 'register-client-reply': this.stream.send(frame(1, 2, 0, 0, array8(encoder.encode(message.id)))); return;
			case 'save-yourself': this.stream.send(frame(1, 3, 0, 0, Uint8Array.of(message.saveType, +message.shutdown, message.interactStyle, +message.fast, 0, 0, 0, 0))); return;
			case 'interact': this.stream.send(frame(1, 6)); return;
			case 'die': this.stream.send(frame(1, 9)); return;
			case 'shutdown-cancelled': this.stream.send(frame(1, 10)); return;
			case 'properties-reply': this.stream.send(frame(1, 15, 0, 0, properties(message.props))); return;
			case 'save-yourself-phase2': this.stream.send(frame(1, 17)); return;
			case 'save-complete': this.stream.send(frame(1, 18)); return;
			case 'save-state': return; // D-Bus only
		}
	}

	close(closeStream = true): void {
		if (this.state === 'closed') return;
		this.state = 'closed';
		clearTimeout(this.timer);
		this.offData();
		this.offClose();
		// This connection owns exactly one SmsConn, unlike the C queue scan.
		// Always release the ICE transport even when client teardown fails.
		try { if (this.client) this.sm.manager.closeConnection(this.client); }
		finally {
			try { if (closeStream) this.stream.close(); }
			finally { this.onClosed?.(); }
		}
	}
}

// libICE's XSMP auth callback uses the ICE cookie for both handshakes.
// The same cookie must be published in both authority entries.
export function listenIce(listener: IceListener, path: string, sm: SmLayer, cookie: Uint8Array): () => void {
	if (cookie.length !== 16) throw new Error('ICE requires a 16-byte magic cookie');
	const connections = new Set<IceConnection>();
	const off = listener.listen(path, (stream, hostname) => {
		const conn = new IceConnection(stream, sm, hostname, cookie, () => connections.delete(conn));
		connections.add(conn);
	});
	return () => {
		off();
		for (const connection of connections) connection.close();
		connections.clear();
	};
}

// ice_auth_proc never grants host-based authentication. The peer must
// complete the cookie exchange, even when it is a local guest process.
export function iceHostAuth(_hostname: string): boolean { return false; }

// ice_auth_add generates a distinct entry for each protocol. libICE's
// _IcePoMagicCookie1Proc and _IcePaMagicCookie1Proc actually look up ICE
// for both handshakes, including XSMP.
export function iceAuthEntry(protocol: 'ICE' | 'XSMP', networkId: string,
	cookie: Uint8Array = crypto.getRandomValues(new Uint8Array(16))): IceAuthFileEntry {
	if (cookie.length !== 16) throw new Error('ICE requires a 16-byte magic cookie');
	return { protocolName: protocol, protocolData: new Uint8Array(),
		networkId, authName: 'MIT-MAGIC-COOKIE-1', authData: cookie.slice() };
}

// A private authority file means no shared user authority entries are
// overwritten. The same counted-string encoding is used by iceauth.
export function iceAuthority(networkId: string, cookie: Uint8Array, xsmpCookie = cookie): Uint8Array {
	return writeAuthEntries([iceAuthEntry('ICE', networkId, cookie), iceAuthEntry('XSMP', networkId, xsmpCookie)]);
}
