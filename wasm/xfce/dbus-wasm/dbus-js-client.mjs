// A plain JS GDBus wire peer. The router supplies a MessagePort, so the
// same peer works with either daemon implementation and with direct ports.
import { BUS, BUS_PATH, TYPE, ByteStream, makeMessage, header, readBody } from './dbus-wire.mjs';

const encoder = new TextEncoder();

export class DBusRemoteError extends Error {
	constructor(name, message) {
		super(message);
		this.name = name;
	}
}

export class DBusClient {
	constructor(port, { timeout = 25000, little = true, unixFds = false } = {}) {
		if (!port) throw Error('D-Bus unavailable');
		this.port = port;
		this.timeout = timeout;
		this.little = little;
		this.stream = new ByteStream();
		this.auth = 'auth';
		this.unixFds = unixFds;
		this.fdNegotiated = false;
		this.pending = new Map();
		this.listeners = new Set();
		this.closeListeners = new Set();
		this.serial = 0;
		this.closed = false;
		this.uniqueName = null;
		this.authenticated = new Promise((resolve, reject) => {
			this.authResolve = resolve;
			this.authReject = reject;
		});
		this.authTimer = setTimeout(() => this.close(Error('D-Bus authentication timed out')), timeout);
		port.onmessage = ({ data }) => {
			if (data === 'eof') return this.close(Error('D-Bus connection closed'));
			try {
				this.stream.push(data);
				while (this.auth !== 'ready') {
					const line = this.stream.line();
					if (line === null) return;
					if (this.auth === 'auth' && line.startsWith('OK ')) {
						this.guid = line.slice(3);
						if (this.unixFds) {
							this.auth = 'negotiate';
							this.sendText('NEGOTIATE_UNIX_FD\r\n');
						} else this.begin();
					} else if (this.auth === 'negotiate' && (line === 'AGREE_UNIX_FD' || line.startsWith('ERROR'))) {
						this.fdNegotiated = line === 'AGREE_UNIX_FD';
						this.begin();
					} else throw Error('D-Bus authentication rejected: ' + line);
				}
				let message;
				while ((message = this.stream.message())) this.receive(message);
			} catch (error) { this.close(error); }
		};
		port.addEventListener?.('close', () => this.close(Error('D-Bus transport closed')));
		port.addEventListener?.('messageerror', () => this.close(Error('D-Bus transport message error')));
		port.start?.();
		this.sendText('\0AUTH ANONYMOUS 766962654f53\r\n');
	}
	static async connect(router, bus = 'session', options) {
		await router.whenBus(bus);
		const client = new DBusClient(router.connect(bus), options);
		try {
			await client.authenticated;
			[client.uniqueName] = await client.busCall('Hello');
			return client;
		} catch (error) {
			client.close(error);
			throw error;
		}
	}
	begin() {
		this.sendText('BEGIN\r\n');
		this.auth = 'ready';
		clearTimeout(this.authTimer);
		this.authResolve();
	}
	sendText(text) {
		const bytes = encoder.encode(text);
		this.port.postMessage(bytes.buffer, [bytes.buffer]);
	}
	nextSerial() {
		do { this.serial = (this.serial + 1) >>> 0 || 1; } while (this.pending.has(this.serial));
		return this.serial;
	}
	receive(message) {
		const reply = header(message, 'reply');
		if (message.type === TYPE.method_return || message.type === TYPE.error) {
			const pending = this.pending.get(reply);
			if (pending) {
				const values = readBody(message);
				clearTimeout(pending.timer);
				this.pending.delete(reply);
				if (message.type === TYPE.error) pending.reject(new DBusRemoteError(header(message, 'error'), values[0]));
				else pending.resolve(values);
			}
		}
		for (const listener of this.listeners) listener(message);
	}
	onMessage(listener) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	// Close listeners fire once, after the pending calls are rejected.
	// A registration made after closure is not replayed.
	onClose(listener) {
		if (this.closed) return () => {};
		this.closeListeners.add(listener);
		return () => this.closeListeners.delete(listener);
	}
	onSignal(listener) {
		return this.onMessage(message => {
			if (message.type === TYPE.signal) listener({
				sender: header(message, 'sender'), destination: header(message, 'destination'),
				path: header(message, 'path'), interface: header(message, 'interface'),
				member: header(message, 'member'), signature: header(message, 'signature') ?? '',
				values: readBody(message),
			});
		});
	}
	async call({ destination, path, interface: iface, member, signature = '', values = [], flags = 0, grants = [] }) {
		await this.authenticated;
		if (this.closed) throw Error('D-Bus connection closed');
		if (grants.length && !this.fdNegotiated) throw Error('UNIX file descriptor passing not negotiated');
		const serial = this.nextSerial();
		const buffer = makeMessage({ type: TYPE.method_call, flags, serial,
			fields: { destination, path, interface: iface, member, fds: grants.length || undefined }, signature, values, little: this.little });
		if (flags & 1) {
			this.port.postMessage(grants.length ? { bytes: buffer, grants } : buffer, [buffer]);
			return [];
		}
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(serial);
				reject(Error('D-Bus call timed out: ' + member));
			}, this.timeout);
			this.pending.set(serial, { resolve, reject, timer });
			this.port.postMessage(grants.length ? { bytes: buffer, grants } : buffer, [buffer]);
		});
	}
	busCall(member, signature = '', values = []) {
		return this.call({ destination: BUS, path: BUS_PATH, interface: BUS, member, signature, values });
	}
	signal({ destination, path, interface: iface, member, signature = '', values = [] }) {
		const buffer = makeMessage({ type: TYPE.signal, serial: this.nextSerial(),
			fields: { destination, path, interface: iface, member }, signature, values, little: this.little });
		this.port.postMessage(buffer, [buffer]);
	}
	reply(message, signature = '', values = [], errorName) {
		const buffer = makeMessage({ type: errorName ? TYPE.error : TYPE.method_return, flags: 1,
			serial: this.nextSerial(), fields: { destination: header(message, 'sender'), reply: message.serial, error: errorName },
			signature, values, little: this.little });
		this.port.postMessage(buffer, [buffer]);
	}
	close(error = Error('D-Bus connection closed')) {
		if (this.closed) return;
		this.closed = true;
		clearTimeout(this.authTimer);
		this.authReject(error);
		for (const pending of this.pending.values()) {
			clearTimeout(pending.timer);
			pending.reject(error);
		}
		this.pending.clear();
		this.listeners.clear();
		const closeListeners = [...this.closeListeners];
		this.closeListeners.clear();
		try { this.port.postMessage('eof'); } catch { /* transport already closed */ }
		this.port.close();
		for (const listener of closeListeners) {
			try { listener(error); } catch (err) { console.error(err); }
		}
	}
}
