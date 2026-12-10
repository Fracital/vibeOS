// In-process VS Code ptyHost utilityProcess backed by real vibeOS kernel shells (dsh).
// Speaks VS Code's MessagePort binary IPC protocol (vs/base/parts/ipc/common/ipc) on
// both the main-process ("ptyHost", "heartbeat", "logger") and renderer ("ptyHostWindow")
// MessagePorts so VS Code's integrated terminal runs real interactive vibeOS shells.
import type { KernelProcess } from '../dom/kernel';
import type { TerminalPtyPort } from '../dom/terminalPty';
import { EventEmitterShim } from './nodeShims';
import type { UtilityProcessForkHandler, UtilityProcessHandle } from './runtime';

const DEFAULT_HOME = '/home/user';
const DEFAULT_SHELL = '/bin/dsh';
const DEFAULT_ENV: Record<string, string> = {
	HOME: DEFAULT_HOME,
	PWD: '/home/user/workspace',
	USER: 'user',
	HOSTNAME: 'vibeos',
	PATH: '/usr/local/bin:/usr/bin:/bin',
	TERM: 'xterm-256color',
	SHELL: DEFAULT_SHELL,
	COLORTERM: 'truecolor',
	LANG: 'en_US.UTF-8',
};

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// VS Code IPC wire constants (matches vs/base/parts/ipc/common/ipc.ts).
const DATA_TYPE_UNDEFINED = 0;
const DATA_TYPE_STRING = 1;
const DATA_TYPE_BUFFER = 2;
const DATA_TYPE_VSBUFFER = 3;
const DATA_TYPE_ARRAY = 4;
const DATA_TYPE_OBJECT = 5;
const DATA_TYPE_INT = 6;

const REQ_PROMISE = 100;
const REQ_PROMISE_CANCEL = 101;
const REQ_EVENT_LISTEN = 102;
const REQ_EVENT_DISPOSE = 103;

const RES_INITIALIZE = 200;
const RES_PROMISE_SUCCESS = 201;
const RES_PROMISE_ERROR = 202;
const RES_EVENT_FIRE = 204;

class ByteReader {
	public pos = 0;
	private readonly buf: Uint8Array;
	public constructor(buf: Uint8Array) {
		this.buf = buf;
	}

	public readByte(): number {
		if (this.pos >= this.buf.byteLength) return 0;
		return this.buf[this.pos++];
	}

	public readBytes(len: number): Uint8Array {
		const end = Math.min(this.buf.byteLength, this.pos + len);
		const slice = this.buf.subarray(this.pos, end);
		this.pos = end;
		return slice;
	}

	public readVql(): number {
		let value = 0;
		for (let shift = 0; ; shift += 7) {
			const b = this.readByte();
			value |= (b & 0x7f) << shift;
			if ((b & 0x80) === 0) return value;
			if (shift > 35) return value;
		}
	}
}

class ByteWriter {
	private chunks: Uint8Array[] = [];
	private total = 0;

	public writeByte(b: number): void {
		this.chunks.push(new Uint8Array([b & 0xff]));
		this.total += 1;
	}

	public writeBytes(bytes: Uint8Array): void {
		if (bytes.byteLength === 0) return;
		this.chunks.push(bytes);
		this.total += bytes.byteLength;
	}

	public writeVql(num: number): void {
		let n = num >>> 0;
		if (n === 0) {
			this.writeByte(0);
			return;
		}
		const tmp: number[] = [];
		while (n !== 0) {
			let b = n & 0x7f;
			n = n >>> 7;
			if (n > 0) b |= 0x80;
			tmp.push(b);
		}
		this.writeBytes(new Uint8Array(tmp));
	}

	public toUint8Array(): Uint8Array {
		const out = new Uint8Array(this.total);
		let offset = 0;
		for (const chunk of this.chunks) {
			out.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return out;
	}
}

export function encodeIpcValue(writer: ByteWriter, value: unknown): void {
	if (typeof value === 'undefined') {
		writer.writeByte(DATA_TYPE_UNDEFINED);
		return;
	}
	if (typeof value === 'string') {
		const encoded = textEncoder.encode(value);
		writer.writeByte(DATA_TYPE_STRING);
		writer.writeVql(encoded.byteLength);
		writer.writeBytes(encoded);
		return;
	}
	if (value instanceof Uint8Array) {
		writer.writeByte(DATA_TYPE_BUFFER);
		writer.writeVql(value.byteLength);
		writer.writeBytes(value);
		return;
	}
	if (Array.isArray(value)) {
		writer.writeByte(DATA_TYPE_ARRAY);
		writer.writeVql(value.length);
		for (const item of value) {
			encodeIpcValue(writer, item);
		}
		return;
	}
	if (typeof value === 'number' && (value | 0) === value) {
		writer.writeByte(DATA_TYPE_INT);
		writer.writeVql(value);
		return;
	}
	const json = textEncoder.encode(JSON.stringify(value));
	writer.writeByte(DATA_TYPE_OBJECT);
	writer.writeVql(json.byteLength);
	writer.writeBytes(json);
}

export function decodeIpcValue(reader: ByteReader): unknown {
	const type = reader.readByte();
	switch (type) {
		case DATA_TYPE_UNDEFINED:
			return undefined;
		case DATA_TYPE_STRING: {
			const len = reader.readVql();
			return textDecoder.decode(reader.readBytes(len));
		}
		case DATA_TYPE_BUFFER:
		case DATA_TYPE_VSBUFFER: {
			const len = reader.readVql();
			const raw = reader.readBytes(len);
			const copy = new Uint8Array(raw.byteLength);
			copy.set(raw);
			return copy;
		}
		case DATA_TYPE_ARRAY: {
			const len = reader.readVql();
			const arr: unknown[] = [];
			for (let i = 0; i < len; i++) {
				arr.push(decodeIpcValue(reader));
			}
			return arr;
		}
		case DATA_TYPE_OBJECT: {
			const len = reader.readVql();
			const str = textDecoder.decode(reader.readBytes(len));
			return JSON.parse(str);
		}
		case DATA_TYPE_INT:
			return reader.readVql();
		default:
			return undefined;
	}
}

export function encodeIpcMessage(header: unknown, body: unknown = undefined): Uint8Array {
	const writer = new ByteWriter();
	encodeIpcValue(writer, header);
	encodeIpcValue(writer, body);
	return writer.toUint8Array();
}

export function decodeIpcMessage(raw: Uint8Array): { header: unknown; body: unknown } {
	const reader = new ByteReader(raw);
	const header = decodeIpcValue(reader);
	const body = reader.pos < raw.byteLength ? decodeIpcValue(reader) : undefined;
	return { header, body };
}

interface PortLike {
	on(event: string, listener: (ev: { data?: unknown; ports?: unknown[] }) => void): void;
	postMessage(message: unknown, transfer?: unknown[]): void;
	start?(): void;
	close?(): void;
}

interface ShellLaunchConfigLike {
	name?: string;
	executable?: string;
	args?: string[] | string;
	cwd?: string | { fsPath?: string; path?: string };
	env?: Record<string, string | null | undefined>;
	icon?: unknown;
	color?: string;
}

interface PtySession {
	id: number;
	pid: number;
	cwd: string;
	initialCwd: string;
	title: string;
	titleSource: number;
	executable: string;
	args: string[];
	cols: number;
	rows: number;
	icon: unknown;
	color: string | undefined;
	unicodeVersion: string;
	started: boolean;
	exited: boolean;
	pendingInput: Uint8Array[];
	remotePtyId: number | null;
	process: KernelProcess | null;
	transport: TerminalPtyPort | null;
	releaseTransport: (() => void) | null;
}

function getRemotePtyBridge() {
	if (typeof window === 'undefined') return null;
	return window.__vibeosIdeHostBridge?.pty ?? null;
}

interface EventSubscription {
	port: PortLike;
	id: number;
	channel: string;
	event: string;
}

function toUint8Array(data: unknown): Uint8Array | null {
	if (data instanceof Uint8Array) return data;
	if (data instanceof ArrayBuffer) return new Uint8Array(data);
	if (ArrayBuffer.isView(data)) {
		return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	}
	return null;
}

function resolveCwd(rawCwd: unknown, fallback: string): string {
	if (typeof rawCwd === 'string' && rawCwd.trim().length > 0) {
		return rawCwd.trim();
	}
	if (rawCwd && typeof rawCwd === 'object') {
		const obj = rawCwd as { fsPath?: unknown; path?: unknown };
		if (typeof obj.fsPath === 'string' && obj.fsPath.trim().length > 0) {
			return obj.fsPath.trim();
		}
		if (typeof obj.path === 'string' && obj.path.trim().length > 0) {
			return obj.path.trim();
		}
	}
	return fallback;
}

function resolveShellCommand(rawExecutable: unknown): string {
	if (typeof rawExecutable !== 'string' || rawExecutable.trim().length === 0) {
		return DEFAULT_SHELL;
	}
	const cleaned = rawExecutable.trim();
	const base = cleaned.split('/').pop()?.toLowerCase() ?? '';
	if (base === 'sh' || base === 'bash' || base === 'zsh' || base === 'dash' || base === 'fish' || base === 'dsh') {
		return DEFAULT_SHELL;
	}
	return cleaned;
}

function resolveShellArgs(rawArgs: unknown, executable: string): string[] {
	let args: string[];
	if (Array.isArray(rawArgs)) {
		args = rawArgs.map((a) => String(a));
	} else if (typeof rawArgs === 'string' && rawArgs.trim().length > 0) {
		return ['-c', rawArgs];
	} else {
		return [];
	}
	if (executable !== DEFAULT_SHELL) return args;
	const cIdx = args.indexOf('-c');
	if (cIdx !== -1 && cIdx + 1 < args.length) {
		return ['-c', args[cIdx + 1]];
	}
	const filtered: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (a === '--init-file' || a === '--rcfile') {
			i++;
			continue;
		}
		if (
			a === '-l' ||
			a === '--login' ||
			a === '-i' ||
			a === '--interactive' ||
			a === '--norc' ||
			a === '--noprofile'
		) {
			continue;
		}
		filtered.push(a);
	}
	return filtered;
}

function createPtyHostUtilityProcess(pid: number): UtilityProcessHandle {
	const emitter = new EventEmitterShim();
	const sessions = new Map<number, PtySession>();
	const subscriptions = new Set<EventSubscription>();
	const ports = new Set<PortLike>();
	let nextSessionId = 1;
	let killed = false;
	let layoutInfo: unknown = undefined;

	const sendToPort = (port: PortLike, header: unknown, body: unknown = undefined): void => {
		if (killed) return;
		try {
			port.postMessage(encodeIpcMessage(header, body));
		} catch {
			// Ignore closed port errors.
		}
	};

	const fireEvent = (channels: readonly string[], eventName: string, payload: unknown): void => {
		if (killed) return;
		for (const sub of [...subscriptions]) {
			if (sub.event === eventName && channels.includes(sub.channel)) {
				sendToPort(sub.port, [RES_EVENT_FIRE, sub.id], payload);
			}
		}
	};

	const firePtyEvent = (eventName: string, payload: unknown): void => {
		fireEvent(['ptyHost', 'ptyHostWindow'], eventName, payload);
	};

	// Send ptyHost heartbeat every 4.5s (VS Code first timeout is 6s).
	const heartbeatTimer = setInterval(() => {
		if (killed) return;
		fireEvent(['heartbeat'], 'onBeat', undefined);
	}, 4500);

	const shutdownSession = (id: number): void => {
		const session = sessions.get(id);
		if (!session) return;
		sessions.delete(id);
		if (session.exited) return;
		session.exited = true;
		if (session.remotePtyId !== null) {
			const remoteId = session.remotePtyId;
			session.remotePtyId = null;
			getRemotePtyBridge()?.kill(remoteId);
		}
		session.releaseTransport?.();
		session.releaseTransport = null;
		session.transport = null;
		try {
			session.process?.kill();
		} catch {
			// Ignore kill errors on already-exited processes.
		}
		session.process = null;
		firePtyEvent('onProcessExit', { id, event: 0 });
	};

	const handlePtyCall = async (method: string, args: unknown[]): Promise<unknown> => {
		switch (method) {
			case 'createProcess': {
				const launchConfig = (args[0] && typeof args[0] === 'object' ? args[0] : {}) as ShellLaunchConfigLike;
				const cwdArg = args[1];
				const cols = typeof args[2] === 'number' && args[2] > 0 ? Math.floor(args[2]) : 80;
				const rows = typeof args[3] === 'number' && args[3] > 0 ? Math.floor(args[3]) : 24;
				const unicodeVersion = typeof args[4] === 'string' ? args[4] : '11';

				const cwd = resolveCwd(launchConfig.cwd, resolveCwd(cwdArg, DEFAULT_HOME));
				const executable = resolveShellCommand(launchConfig.executable);
				const shellArgs = resolveShellArgs(launchConfig.args, executable);
				const title =
					typeof launchConfig.name === 'string' && launchConfig.name.trim().length > 0
						? launchConfig.name.trim()
						: 'dsh';

				const id = nextSessionId++;
				const session: PtySession = {
					id,
					pid: -1,
					cwd,
					initialCwd: cwd,
					title,
					titleSource: 0,
					executable,
					args: shellArgs,
					cols,
					rows,
					icon: launchConfig.icon,
					color: launchConfig.color,
					unicodeVersion,
					started: false,
					exited: false,
					pendingInput: [],
					remotePtyId: null,
					process: null,
					transport: null,
					releaseTransport: null,
				};
				sessions.set(id, session);
				return id;
			}

			case 'start': {
				const id = Number(args[0]);
				const session = sessions.get(id);
				if (!session || session.exited) {
					return { message: `Terminal session ${id} not found` };
				}
				if (session.started) return undefined;
				session.started = true;

				try {
					const emitChunk = (chunk: string): void => {
						if (!chunk || session.exited || killed) return;
						firePtyEvent('onProcessData', { id: session.id, event: chunk });
					};

					const remotePty = getRemotePtyBridge();
					if (remotePty) {
						const spawned = await remotePty.spawn({
							executable: session.executable,
							args: session.args,
							cwd: session.cwd,
							cols: session.cols,
							rows: session.rows,
							onData: emitChunk,
							onExit: (code) => {
								if (session.exited) return;
								session.exited = true;
								session.remotePtyId = null;
								sessions.delete(session.id);
								firePtyEvent('onProcessExit', { id: session.id, event: typeof code === 'number' ? code : 0 });
							},
						});

						if (killed || session.exited) {
							remotePty.kill(spawned.ptyId);
							return undefined;
						}

						session.remotePtyId = spawned.ptyId;
						session.pid = spawned.pid;
						session.cwd = spawned.cwd;
						session.initialCwd = spawned.cwd;

						if (session.pendingInput.length > 0) {
							const queued = session.pendingInput.splice(0, session.pendingInput.length);
							for (const chunk of queued) {
								remotePty.write(spawned.ptyId, chunk);
							}
						}

						firePtyEvent('onProcessReady', {
							id: session.id,
							event: { pid: spawned.pid, cwd: session.cwd },
						});
						firePtyEvent('onDidChangeProperty', {
							id: session.id,
							property: { type: 'initialCwd', value: session.initialCwd },
						});
						firePtyEvent('onDidChangeProperty', {
							id: session.id,
							property: { type: 'cwd', value: session.cwd },
						});
						firePtyEvent('onDidChangeProperty', {
							id: session.id,
							property: { type: 'title', value: session.title },
						});
						return undefined;
					}

					const { getKernel, KERNEL_HOME, KERNEL_SHELL } = await import('../dom/kernel');
					const { TerminalPtyPort, registerTerminalPort } = await import('../dom/terminalPty');
					const kernel = await getKernel();
					let proc: KernelProcess;
					try {
						proc = await kernel.spawn(session.executable, session.args, {
							cwd: session.cwd,
							pty: { cols: session.cols, rows: session.rows },
						});
					} catch {
						// Fall back to default shell and home directory if requested executable/cwd failed.
						session.cwd = KERNEL_HOME;
						session.initialCwd = KERNEL_HOME;
						proc = await kernel.spawn(KERNEL_SHELL, [], {
							cwd: KERNEL_HOME,
							pty: { cols: session.cols, rows: session.rows },
						});
					}

					if (killed || session.exited) {
						try {
							proc.kill();
						} catch {
							// Ignore.
						}
						return undefined;
					}

					session.process = proc;
					session.pid = proc.pid;
					const master = proc.master;
					const streamDecoder = new TextDecoder();

					if (master) {
						const transport = new TerminalPtyPort(
							{
								write: (bytes) => master.masterWrite(bytes),
								resize: (size) => master.resize(size.columns, size.rows),
								output: (bytes) => emitChunk(streamDecoder.decode(bytes, { stream: true })),
								error: (error) => emitChunk(`\r\n[Terminal transport error: ${String(error)}]\r\n`),
							},
							{ columns: session.cols, rows: session.rows, pixelWidth: 0, pixelHeight: 0 }
						);
						session.transport = transport;
						session.releaseTransport = registerTerminalPort(proc.pid, transport);
						master.onMasterData((bytes) => {
							emitChunk(streamDecoder.decode(bytes, { stream: true }));
						});

						// Flush any input typed while kernel.spawn was resolving.
						if (session.pendingInput.length > 0) {
							const queued = session.pendingInput.splice(0, session.pendingInput.length);
							for (const chunk of queued) {
								transport.write(chunk);
							}
						}
					} else {
						const pump = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
							const reader = stream.getReader();
							const dec = new TextDecoder();
							try {
								for (;;) {
									const { done, value } = await reader.read();
									if (done) break;
									if (value?.length) {
										emitChunk(dec.decode(value, { stream: true }).replace(/\r?\n/g, '\r\n'));
									}
								}
							} catch {
								// Ignore stream close errors.
							}
						};
						void pump(proc.stdout);
						void pump(proc.stderr);
					}

					firePtyEvent('onProcessReady', {
						id: session.id,
						event: { pid: proc.pid, cwd: session.cwd },
					});
					firePtyEvent('onDidChangeProperty', {
						id: session.id,
						property: { type: 'initialCwd', value: session.initialCwd },
					});
					firePtyEvent('onDidChangeProperty', {
						id: session.id,
						property: { type: 'cwd', value: session.cwd },
					});
					firePtyEvent('onDidChangeProperty', {
						id: session.id,
						property: { type: 'title', value: session.title },
					});

					void proc.exit
						.then((code) => {
							if (session.exited) return;
							session.exited = true;
							session.releaseTransport?.();
							session.releaseTransport = null;
							session.transport = null;
							session.process = null;
							sessions.delete(session.id);
							firePtyEvent('onProcessExit', { id: session.id, event: typeof code === 'number' ? code : 0 });
						})
						.catch(() => {
							if (session.exited) return;
							session.exited = true;
							session.releaseTransport?.();
							session.releaseTransport = null;
							session.transport = null;
							session.process = null;
							sessions.delete(session.id);
							firePtyEvent('onProcessExit', { id: session.id, event: 1 });
						});

					return undefined;
				} catch (err) {
					return { message: err instanceof Error ? err.message : String(err) };
				}
			}

			case 'input': {
				const id = Number(args[0]);
				const data = typeof args[1] === 'string' ? args[1] : '';
				const session = sessions.get(id);
				if (!session || session.exited || !data) return undefined;
				const bytes = textEncoder.encode(data);
				if (session.remotePtyId !== null) {
					getRemotePtyBridge()?.write(session.remotePtyId, bytes);
				} else if (session.transport) {
					session.transport.write(bytes);
				} else if (session.process) {
					void session.process.stdin.write(bytes).catch(() => {});
				} else {
					session.pendingInput.push(bytes);
				}
				return undefined;
			}

			case 'processBinary': {
				const id = Number(args[0]);
				const data = typeof args[1] === 'string' ? args[1] : '';
				const session = sessions.get(id);
				if (!session || session.exited || !data) return undefined;
				const bytes = new Uint8Array(data.length);
				for (let i = 0; i < data.length; i++) {
					bytes[i] = data.charCodeAt(i) & 0xff;
				}
				if (session.remotePtyId !== null) {
					getRemotePtyBridge()?.write(session.remotePtyId, bytes);
				} else if (session.transport) {
					session.transport.write(bytes);
				} else {
					session.pendingInput.push(bytes);
				}
				return undefined;
			}

			case 'resize': {
				const id = Number(args[0]);
				const cols = typeof args[1] === 'number' && args[1] > 0 ? Math.floor(args[1]) : 80;
				const rows = typeof args[2] === 'number' && args[2] > 0 ? Math.floor(args[2]) : 24;
				const pixelWidth = typeof args[3] === 'number' ? Math.floor(args[3]) : 0;
				const pixelHeight = typeof args[4] === 'number' ? Math.floor(args[4]) : 0;
				const session = sessions.get(id);
				if (!session || session.exited) return undefined;
				session.cols = cols;
				session.rows = rows;
				if (session.remotePtyId !== null) {
					getRemotePtyBridge()?.resize(session.remotePtyId, cols, rows, pixelWidth, pixelHeight);
				} else {
					session.transport?.resize({ columns: cols, rows, pixelWidth, pixelHeight });
				}
				return undefined;
			}

			case 'shutdown': {
				const id = Number(args[0]);
				shutdownSession(id);
				return undefined;
			}

			case 'shutdownAll': {
				for (const id of [...sessions.keys()]) {
					shutdownSession(id);
				}
				return undefined;
			}

			case 'sendSignal': {
				const id = Number(args[0]);
				const signal = typeof args[1] === 'string' ? args[1] : '';
				const session = sessions.get(id);
				if (!session || session.exited) return undefined;
				if (signal === 'SIGINT') {
					if (session.remotePtyId !== null) {
						getRemotePtyBridge()?.kill(session.remotePtyId, 'SIGINT');
					} else {
						session.transport?.write(new Uint8Array([3]));
					}
				} else if (signal === 'SIGKILL' || signal === 'SIGTERM') {
					shutdownSession(id);
				}
				return undefined;
			}

			case 'getDefaultSystemShell':
				return DEFAULT_SHELL;

			case 'getEnvironment': {
				try {
					const { KERNEL_ENV } = await import('../dom/kernel');
					return {
						...KERNEL_ENV,
						COLORTERM: 'truecolor',
						LANG: 'en_US.UTF-8',
					};
				} catch {
					return { ...DEFAULT_ENV };
				}
			}

			case 'getProfiles':
				return [
					{
						profileName: 'dsh',
						path: DEFAULT_SHELL,
						isDefault: true,
					},
				];

			case 'listProcesses':
				return [...sessions.values()].map((s) => ({
					id: s.id,
					pid: s.pid,
					cwd: s.cwd,
					title: s.title,
					titleSource: s.titleSource,
					isOrphan: false,
					icon: s.icon,
					color: s.color,
					fixedDimensions: undefined,
					environmentVariableCollections: undefined,
					reconnectionProperties: undefined,
					waitOnExit: undefined,
					exitMessage: undefined,
				}));

			case 'getInitialCwd': {
				const session = sessions.get(Number(args[0]));
				return session?.initialCwd ?? DEFAULT_HOME;
			}

			case 'getCwd': {
				const session = sessions.get(Number(args[0]));
				return session?.cwd ?? DEFAULT_HOME;
			}

			case 'refreshProperty': {
				const session = sessions.get(Number(args[0]));
				const propType = String(args[1] ?? '');
				if (!session) return undefined;
				if (propType === 'cwd') return session.cwd;
				if (propType === 'initialCwd') return session.initialCwd;
				if (propType === 'title') return session.title;
				if (propType === 'hasChildProcesses') return false;
				return undefined;
			}

			case 'updateProperty': {
				const session = sessions.get(Number(args[0]));
				const propType = String(args[1] ?? '');
				if (session) {
					if (propType === 'cwd' && typeof args[2] === 'string') session.cwd = args[2];
					if (propType === 'title' && typeof args[2] === 'string') session.title = args[2];
				}
				return undefined;
			}

			case 'updateTitle': {
				const session = sessions.get(Number(args[0]));
				if (session && typeof args[1] === 'string') {
					session.title = args[1];
					if (typeof args[2] === 'number') session.titleSource = args[2];
				}
				return undefined;
			}

			case 'updateIcon': {
				const session = sessions.get(Number(args[0]));
				if (session) {
					session.icon = args[2];
					if (typeof args[3] === 'string') session.color = args[3];
				}
				return undefined;
			}

			case 'setUnicodeVersion': {
				const session = sessions.get(Number(args[0]));
				if (session && typeof args[1] === 'string') session.unicodeVersion = args[1];
				return undefined;
			}

			case 'getLatency':
			case 'getPerformanceMarks':
				return [];

			case 'setTerminalLayoutInfo':
				layoutInfo = args[0];
				return undefined;

			case 'getTerminalLayoutInfo':
				return layoutInfo;

			case 'serializeTerminalState':
				return '';

			case 'getWslPath':
				return typeof args[0] === 'string' ? args[0] : '';

			case 'getRevivedPtyNewId':
				return undefined;

			case 'attachToProcess':
			case 'detachFromProcess':
			case 'clearBuffer':
			case 'acknowledgeDataEvent':
			case 'setNextCommandId':
			case 'setParentWindow':
			case 'orphanQuestionReply':
			case 'installAutoReply':
			case 'uninstallAllAutoReplies':
			case 'reduceConnectionGraceTime':
			case 'reviveTerminalProcesses':
			case 'requestDetachInstance':
			case 'acceptDetachInstanceReply':
			case 'freePortKillProcess':
			case 'refreshIgnoreProcessNames':
				return undefined;

			default:
				return undefined;
		}
	};

	const handleLoggerCall = (method: string): unknown => {
		switch (method) {
			case 'getRegisteredLoggers':
				return [];
			case 'getLogLevel':
				return 3;
			default:
				return undefined;
		}
	};

	const attachPort = (port: PortLike): void => {
		if (killed) return;
		ports.add(port);
		let handshakeDone = false;

		port.on('message', (ev: { data?: unknown }) => {
			if (killed) return;
			const raw = toUint8Array(ev?.data);
			if (!raw || raw.byteLength === 0) return;

			if (!handshakeDone) {
				handshakeDone = true;
				// Client sent its initial context string; acknowledge with ResponseType.Initialize (200).
				sendToPort(port, [RES_INITIALIZE], undefined);
				return;
			}

			let header: unknown;
			let body: unknown;
			try {
				({ header, body } = decodeIpcMessage(raw));
			} catch {
				return;
			}
			if (!Array.isArray(header) || header.length < 2) return;

			const reqType = header[0];
			const reqId = Number(header[1]);

			if (reqType === REQ_PROMISE) {
				const channelName = String(header[2] ?? '');
				const methodName = String(header[3] ?? '');
				const callArgs = Array.isArray(body) ? body : body === undefined ? [] : [body];

				const promise =
					channelName === 'ptyHost' || channelName === 'ptyHostWindow'
						? handlePtyCall(methodName, callArgs)
						: channelName === 'logger'
							? Promise.resolve(handleLoggerCall(methodName))
							: Promise.resolve(undefined);

				void promise.then(
					(result) => {
						sendToPort(port, [RES_PROMISE_SUCCESS, reqId], result);
					},
					(err: unknown) => {
						const e = err instanceof Error ? err : new Error(String(err));
						sendToPort(port, [RES_PROMISE_ERROR, reqId], {
							message: e.message,
							name: e.name,
							stack: e.stack ? e.stack.split('\n') : [],
						});
					}
				);
			} else if (reqType === REQ_EVENT_LISTEN) {
				const channelName = String(header[2] ?? '');
				const eventName = String(header[3] ?? '');
				const sub: EventSubscription = {
					port,
					id: reqId,
					channel: channelName,
					event: eventName,
				};
				subscriptions.add(sub);
				if (channelName === 'heartbeat' && eventName === 'onBeat') {
					queueMicrotask(() => {
						if (!killed && subscriptions.has(sub)) {
							sendToPort(port, [RES_EVENT_FIRE, reqId], undefined);
						}
					});
				}
			} else if (reqType === REQ_EVENT_DISPOSE || reqType === REQ_PROMISE_CANCEL) {
				for (const sub of [...subscriptions]) {
					if (sub.port === port && sub.id === reqId) {
						subscriptions.delete(sub);
					}
				}
			}
		});

		port.on('close', () => {
			ports.delete(port);
			for (const sub of [...subscriptions]) {
				if (sub.port === port) {
					subscriptions.delete(sub);
				}
			}
		});

		port.start?.();
	};

	const handle: UtilityProcessHandle = Object.assign(emitter, {
		pid,
		stdout: null,
		stderr: null,
		postMessage: (_message: unknown, transfer?: unknown[]) => {
			if (killed) return;
			if (Array.isArray(transfer)) {
				for (const item of transfer) {
					if (item && typeof item === 'object' && typeof (item as PortLike).on === 'function') {
						attachPort(item as PortLike);
					}
				}
			}
		},
		kill: () => {
			if (killed) return false;
			killed = true;
			clearInterval(heartbeatTimer);
			for (const id of [...sessions.keys()]) {
				shutdownSession(id);
			}
			for (const port of [...ports]) {
				try {
					port.close?.();
				} catch {
					// Ignore.
				}
			}
			ports.clear();
			subscriptions.clear();
			queueMicrotask(() => handle.emit('exit', 0));
			return true;
		},
	});

	queueMicrotask(() => handle.emit('spawn'));
	return handle;
}

export function createVscodePtyHostHandler(): UtilityProcessForkHandler {
	return (_modulePath: string, _args: string[], options: Record<string, unknown>, pid: number) => {
		const env = options?.env && typeof options.env === 'object' ? (options.env as Record<string, unknown>) : null;
		const entrypoint = typeof env?.VSCODE_ESM_ENTRYPOINT === 'string' ? env.VSCODE_ESM_ENTRYPOINT : '';
		const serviceName = typeof options?.serviceName === 'string' ? options.serviceName : '';
		if (entrypoint === 'vs/platform/terminal/node/ptyHostMain' || serviceName.startsWith('ptyHost')) {
			return createPtyHostUtilityProcess(pid);
		}
		return null;
	};
}
