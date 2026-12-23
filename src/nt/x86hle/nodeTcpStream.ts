import type { WinNetStream, WinNetStreamKind, WinNetStreamOpener } from './wispStream';

export interface NodeNetSocketLike {
	readonly writableLength: number;
	setNoDelay(noDelay?: boolean): unknown;
	on(event: 'connect', listener: () => void): unknown;
	on(event: 'data', listener: (chunk: Uint8Array) => void): unknown;
	on(event: 'drain', listener: () => void): unknown;
	on(event: 'end', listener: () => void): unknown;
	on(event: 'close', listener: (hadError: boolean) => void): unknown;
	on(event: 'error', listener: (err: { code?: string }) => void): unknown;
	write(data: Uint8Array): boolean;
	destroy(): unknown;
}

export interface NodeNetLike {
	createConnection(options: { host: string; port: number }): NodeNetSocketLike;
}

// Load node:net via process.getBuiltinModule so browser bundlers (Vite/Astro/Rollup)
// never see a static import of a Node built-in module.
function loadNodeNetBuiltin(): NodeNetLike | null {
	const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
	if (!proc || typeof proc.getBuiltinModule !== 'function') return null;
	try {
		const mod = proc.getBuiltinModule('node:net') as Partial<NodeNetLike> | undefined;
		if (mod && typeof mod.createConnection === 'function') {
			return mod as NodeNetLike;
		}
	} catch {
		// Non-Node runtime or restricted built-in loader.
	}
	return null;
}

function mapNodeSocketErrorCode(code: string | undefined): number {
	switch (code) {
		case 'ECONNREFUSED':
			return 0x44;
		case 'ETIMEDOUT':
			return 0x43;
		case 'EHOSTUNREACH':
		case 'ENETUNREACH':
			return 0x42;
		case 'EADDRNOTAVAIL':
			return 0x41;
		default:
			return 0x03;
	}
}

export function createNodeTcpStreamOpener(netModule?: NodeNetLike): WinNetStreamOpener {
	const net = netModule ?? loadNodeNetBuiltin();
	if (!net) {
		throw new Error('node:net is unavailable in this runtime');
	}
	return (host: string, port: number, kind: WinNetStreamKind): WinNetStream => {
		if (kind !== 'tcp') {
			throw new Error(`Unsupported headless stream kind: ${kind}`);
		}
		const chunks: Uint8Array[] = [];
		let queuedBytes = 0;
		let closed = false;
		let closeReason = 0;
		let established = false;
		let onReadable: (() => void) | null = null;
		const waiters: Array<() => void> = [];
		const estWaiters: Array<() => void> = [];
		const writeWaiters: Array<() => void> = [];
		const wake = (list: Array<() => void>): void => {
			while (list.length > 0) list.shift()?.();
		};
		const notify = (): void => {
			wake(waiters);
			if (established || closed) wake(estWaiters);
			if (closed) wake(writeWaiters);
			onReadable?.();
		};
		const sock = net.createConnection({ host, port });
		sock.setNoDelay(true);
		sock.on('connect', () => {
			established = true;
			notify();
		});
		sock.on('data', (buf: Uint8Array) => {
			chunks.push(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice());
			queuedBytes += buf.byteLength;
			notify();
		});
		sock.on('drain', () => {
			wake(writeWaiters);
			onReadable?.();
		});
		sock.on('end', () => {
			closed = true;
			if (closeReason === 0) closeReason = 0x02;
			notify();
		});
		sock.on('close', (hadError: boolean) => {
			closed = true;
			if (closeReason === 0) closeReason = hadError ? 0x03 : 0x02;
			notify();
		});
		sock.on('error', (err: { code?: string }) => {
			closed = true;
			closeReason = mapNodeSocketErrorCode(err?.code);
			notify();
		});
		return {
			kind,
			host,
			port,
			get available() {
				return queuedBytes;
			},
			get closed() {
				return closed;
			},
			get closeReason() {
				return closeReason;
			},
			get established() {
				return established;
			},
			get bufferedAmount() {
				return sock.writableLength;
			},
			get onReadable() {
				return onReadable;
			},
			set onReadable(fn: (() => void) | null) {
				onReadable = fn;
			},
			send(data: Uint8Array): void {
				if (!closed) sock.write(data);
			},
			read(max: number, peek = false): Uint8Array | null {
				if (queuedBytes === 0 || max <= 0) return null;
				const out = new Uint8Array(Math.min(max, queuedBytes));
				let off = 0;
				let ci = 0;
				while (off < out.length && ci < chunks.length) {
					const c = chunks[ci];
					const take = Math.min(c.length, out.length - off);
					out.set(c.subarray(0, take), off);
					off += take;
					if (!peek) {
						if (take === c.length) chunks.shift();
						else chunks[0] = c.subarray(take);
						queuedBytes -= take;
					} else {
						ci++;
					}
				}
				return out.subarray(0, off);
			},
			waitReadable(timeoutMs = 0): Promise<void> {
				if (queuedBytes > 0 || closed) return Promise.resolve();
				return new Promise<void>((resolve) => {
					const done = () => {
						if (timer) clearTimeout(timer);
						resolve();
					};
					waiters.push(done);
					const timer = timeoutMs > 0 ? setTimeout(done, timeoutMs) : null;
				});
			},
			waitEstablished(timeoutMs = 0): Promise<void> {
				if (established || closed) return Promise.resolve();
				return new Promise<void>((resolve) => {
					const done = () => {
						if (timer) clearTimeout(timer);
						resolve();
					};
					estWaiters.push(done);
					const timer = timeoutMs > 0 ? setTimeout(done, timeoutMs) : null;
				});
			},
			waitWritable(timeoutMs = 0): Promise<void> {
				if (closed || sock.writableLength === 0) return Promise.resolve();
				return new Promise<void>((resolve) => {
					const done = () => {
						if (timer) clearTimeout(timer);
						resolve();
					};
					writeWaiters.push(done);
					const timer = timeoutMs > 0 ? setTimeout(done, timeoutMs) : null;
				});
			},
			close(): void {
				closed = true;
				if (closeReason === 0) closeReason = 0x02;
				sock.destroy();
				notify();
			},
		};
	};
}

export function tryCreateNodeTcpStreamOpener(netModule?: NodeNetLike): WinNetStreamOpener | null {
	const net = netModule ?? loadNodeNetBuiltin();
	if (!net) return null;
	return createNodeTcpStreamOpener(net);
}
