// Async Node-style process API for the browser host. Guest workers also
// provide their own node:child_process module inside Dusk.
import { getKernel, KERNEL_SHELL } from './kernel';
import type { KernelProcess, ProcessOptions, VibeKernel } from './kernel';

export interface SpawnOptions extends ProcessOptions {
	timeout?: number;
	killSignal?: GuestSignal;
}
export interface ExecOptions extends SpawnOptions {
	maxBuffer?: number;
	encoding?: 'utf8' | 'utf-8';
}
export interface ExecOutput {
	stdout: string;
	stderr: string;
	code: number;
	pid: number;
}
type ChildEvent = 'spawn' | 'exit' | 'close' | 'error';
type Listener = (...values: unknown[]) => void;
export type GuestSignal =
	| 'SIGKILL'
	| 'SIGTERM'
	| 'SIGHUP'
	| 'SIGINT'
	| 'SIGQUIT'
	| 'SIGUSR1'
	| 'SIGUSR2'
	| 'SIGALRM'
	| 'SIGPIPE'
	| 'SIGCONT'
	| 'SIGSTOP'
	| 'SIGTSTP'
	| 'SIGWINCH';
// Signals whose default action ends the process (see src/dom/jobControl.ts).
const fatalByDefault = new Set([
	'SIGKILL',
	'SIGTERM',
	'SIGHUP',
	'SIGINT',
	'SIGQUIT',
	'SIGUSR1',
	'SIGUSR2',
	'SIGALRM',
	'SIGPIPE',
]);

export class VibeChildProcess {
	readonly pid: number;
	readonly spawnfile: string;
	readonly spawnargs: string[];
	readonly stdin: KernelProcess['stdin'];
	readonly stdout: ReadableStream<Uint8Array>;
	readonly stderr: ReadableStream<Uint8Array>;
	readonly exited: Promise<number>;
	exitCode: number | null = null;
	signalCode: GuestSignal | null = null;
	killed = false;
	connected = false;
	private readonly handle: KernelProcess;
	private readonly manager: VibeKernel['manager'];
	private readonly listeners = new Map<ChildEvent, Set<Listener>>();
	private pendingTimeout?: ReturnType<typeof setTimeout>;
	private pendingTermination?: ReturnType<typeof setTimeout>;
	private abortSignal?: AbortSignal;
	private abortListener?: () => void;
	private spawned = false;
	private exitedBeforeSpawn?: { code: number; signal: GuestSignal | null };

	constructor(
		command: string,
		args: string[],
		handle: KernelProcess,
		manager: VibeKernel['manager'],
		options?: SpawnOptions
	) {
		this.pid = handle.pid;
		this.spawnfile = command;
		this.spawnargs = [command, ...args];
		this.stdin = handle.stdin;
		this.stdout = handle.stdout;
		this.stderr = handle.stderr;
		this.handle = handle;
		this.manager = manager;
		if (options?.timeout && options.timeout > 0)
			this.pendingTimeout = setTimeout(() => this.kill(options.killSignal ?? 'SIGTERM'), options.timeout);
		if (options?.signal) {
			this.abortSignal = options.signal;
			this.abortListener = () => this.kill(options.killSignal ?? 'SIGTERM');
			options.signal.addEventListener('abort', this.abortListener, { once: true });
			if (options.signal.aborted) this.kill('SIGTERM');
		}
		this.exited = handle.exit
			.then((code) => {
				this.exitCode = code;
				this.release();
				if (this.spawned) this.finishExit(code, this.signalCode);
				else this.exitedBeforeSpawn = { code, signal: this.signalCode };
				return code;
			})
			.catch((error) => {
				this.release();
				this.emit('error', error);
				throw error;
			});
		// spawn() is async in the browser. Defer the event until after callers
		// receive the returned handle and can attach Node-style listeners.
		setTimeout(() => {
			this.spawned = true;
			this.emit('spawn');
			if (this.exitedBeforeSpawn) this.finishExit(this.exitedBeforeSpawn.code, this.exitedBeforeSpawn.signal);
		}, 0);
	}
	private finishExit(code: number, signal: GuestSignal | null): void {
		this.emit('exit', code, signal);
		queueMicrotask(() => this.emit('close', code, signal));
	}
	private release(): void {
		if (this.pendingTimeout) clearTimeout(this.pendingTimeout);
		if (this.pendingTermination) clearTimeout(this.pendingTermination);
		if (this.abortSignal && this.abortListener) this.abortSignal.removeEventListener('abort', this.abortListener);
	}
	private emit(event: ChildEvent, ...values: unknown[]): void {
		for (const listener of [...(this.listeners.get(event) ?? [])]) {
			try {
				listener(...values);
			} catch (error) {
				queueMicrotask(() => {
					throw error;
				});
			}
		}
	}
	on(event: ChildEvent, listener: Listener): this {
		if (!this.listeners.has(event)) this.listeners.set(event, new Set());
		this.listeners.get(event)!.add(listener);
		return this;
	}
	once(event: ChildEvent, listener: Listener): this {
		const wrapped: Listener = (...values) => {
			this.off(event, wrapped);
			listener(...values);
		};
		return this.on(event, wrapped);
	}
	off(event: ChildEvent, listener: Listener): this {
		this.listeners.get(event)?.delete(listener);
		return this;
	}
	removeAllListeners(event?: ChildEvent): this {
		if (event) this.listeners.delete(event);
		else this.listeners.clear();
		return this;
	}
	kill(signal: GuestSignal = 'SIGTERM'): boolean {
		if (
			!(
				[
					'SIGKILL',
					'SIGTERM',
					'SIGHUP',
					'SIGINT',
					'SIGQUIT',
					'SIGUSR1',
					'SIGUSR2',
					'SIGALRM',
					'SIGPIPE',
					'SIGCONT',
					'SIGSTOP',
					'SIGTSTP',
					'SIGWINCH',
				] as string[]
			).includes(signal)
		)
			throw Error('Unsupported signal: ' + signal);
		if (this.exitCode !== null || !this.manager.getProcess(this.pid)) return false;
		this.killed = true;
		// The kernel applies default dispositions, handler grace periods and
		// 128+n exit statuses; a guest handler may still catch the signal.
		this.manager._deliverSignal(this.pid, signal);
		if (fatalByDefault.has(signal)) this.signalCode = signal;
		return true;
	}
	wait(): Promise<number> {
		return this.exited;
	}
	send(_message: unknown): never {
		throw Object.assign(Error('IPC is not available for browser fork()'), { code: 'ERR_IPC_CHANNEL_CLOSED' });
	}
}

export const spawn = async (
	command: string,
	args: string[] = [],
	options: SpawnOptions = {}
): Promise<VibeChildProcess> => {
	if (typeof command !== 'string' || !command.trim()) throw new TypeError('spawn requires a command');
	if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string'))
		throw new TypeError('spawn arguments must be an array of strings');
	if (options.signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError');
	const kernel = await getKernel();
	if (options.signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError');
	// The wrapper owns graceful AbortSignal handling. Letting both this
	// wrapper and kernel.spawn subscribe would hard-kill the worker at once.
	const handle = await kernel.spawn(command, args, { ...options, signal: undefined });
	return new VibeChildProcess(command, args, handle, kernel.manager, options);
};
export const fork = async (
	modulePath: string,
	args: string[] = [],
	options: SpawnOptions = {}
): Promise<VibeChildProcess> => spawn('/bin/node', [modulePath, ...args], options);

const consume = async (
	stream: ReadableStream<Uint8Array>,
	child: VibeChildProcess,
	maxBuffer: number
): Promise<string> => {
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (!value) continue;
		size += value.byteLength;
		if (size > maxBuffer) {
			child.kill();
			throw Object.assign(Error('ERR_CHILD_PROCESS_STDIO_MAXBUFFER: output exceeded maxBuffer'), {
				code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
			});
		}
		chunks.push(value);
	}
	const joined = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		joined.set(chunk, offset);
		offset += chunk.length;
	}
	return new TextDecoder().decode(joined);
};
export class ChildProcessError extends Error {
	readonly code: number;
	readonly stdout: string;
	readonly stderr: string;
	readonly cmd: string;
	constructor(command: string, code: number, stdout: string, stderr: string) {
		super('Command failed with code ' + code + ': ' + command + (stderr ? '\n' + stderr.trimEnd() : ''));
		this.name = 'ChildProcessError';
		this.code = code;
		this.stdout = stdout;
		this.stderr = stderr;
		this.cmd = command;
	}
}
export const execFile = async (
	command: string,
	args: string[] = [],
	options: ExecOptions = {}
): Promise<ExecOutput> => {
	const maxBuffer = options.maxBuffer ?? 1024 * 1024;
	if (!Number.isFinite(maxBuffer) || maxBuffer <= 0) throw new RangeError('maxBuffer must be positive');
	const child = await spawn(command, args, options);
	const [output, code] = await Promise.all([
		Promise.all([consume(child.stdout, child, maxBuffer), consume(child.stderr, child, maxBuffer)]),
		child.exited,
	]);
	const [stdout, stderr] = output;
	if (code !== 0) throw new ChildProcessError(child.spawnargs.join(' '), code, stdout, stderr);
	return { stdout, stderr, code, pid: child.pid };
};
export const exec = async (command: string, options: ExecOptions = {}): Promise<ExecOutput> =>
	execFile(KERNEL_SHELL, ['-c', command], options);
export const spawnSync = (): never => {
	throw Object.assign(Error('Synchronous processes are unavailable on the browser main thread'), {
		code: 'ERR_SYNC_PROCESS_UNAVAILABLE',
	});
};
export const childProcess = { spawn, exec, execFile, fork, spawnSync };
