// Terminal-side foreground ownership, independent of the shell editor.
// The session provider owns termios, process groups, EOF and signal delivery.
import type { GuestPty, GuestPtyHandlers, GuestPtyOptions, GuestWinsize } from './nativeSession';

export type PtySpawn = (argv: readonly string[], options: GuestPtyOptions, handlers: GuestPtyHandlers) => Promise<GuestPty>;
export interface TerminalTransport {
	write(bytes: Uint8Array): void | Promise<void>;
	resize(size: GuestWinsize): void | Promise<void>;
	// Read the actual outer PTY before input and foreground handoff; initial GTK allocation
	// may have been provisional and SIGWINCH may have raced registration.
	getWinsize?(): Promise<GuestWinsize>;
	output(bytes: Uint8Array): void | Promise<void>;
	error(error: unknown): void;
}
interface Foreground {
	job?: GuestPty;
	input: Uint8Array[];
	writing: boolean;
	ready: number;
	waitWritable?: () => void;
	ended: boolean;
	exited: boolean;
	status?: number;
	finished: boolean;
	done: Promise<number>;
	resolve(status: number): void;
	reject(error: unknown): void;
	resizes: Promise<void>;
}

const isAgain = (error: unknown): boolean =>
	typeof error === 'object' && error !== null && ('errno' in error && error.errno === 6 || 'code' in error && error.code === 'EAGAIN');

// One port per visible terminal, not per program. Reserve the foreground
// before spawning so fast keystrokes cannot enter the shell's editor.
export class TerminalPtyPort {
	private active?: Foreground;
	private closed = false;
	private sizeRevision = 0;
	private queryRevision = 0;
	private appliedQuery = 0;
	private idleResize?: Promise<void>;
	constructor(private readonly idle: TerminalTransport, private size: GuestWinsize) {}
	get ownsForeground(): boolean { return !!this.active; }
	get winsize(): GuestWinsize { return {...this.size}; }

	write(bytes: Uint8Array): void {
		if (this.closed || !bytes.length) return;
		const f = this.active;
		if (!f) {
			void Promise.resolve(this.idle.write(bytes)).catch(this.idle.error);
			return;
		}
		if (f.exited || f.ended) return;
		f.input.push(bytes.slice());
		void this.flush(f);
	}
	resize(size: GuestWinsize): void {
		if (this.closed) return;
		this.sizeRevision++;
		this.applySize(size);
	}

	private applySize(size:GuestWinsize):void {
		this.size = {...size};
		// The shell also needs current geometry when it gets the port back.
		// Keep the native Dusk master's synchronous resize synchronous. If
		// an adapter is asynchronous, serialize updates and await the latest
		// one before sending idle input to its line discipline.
		const apply = () => this.idle.resize(size);
		try {
			const result = this.idleResize ? this.idleResize.then(apply) : apply();
			if (result) {
				const settled = Promise.resolve(result).catch(this.idle.error);
				this.idleResize = settled;
				void settled.then(() => { if (this.idleResize === settled) this.idleResize = undefined; });
			}
		} catch (error) { this.idle.error(error); }
		if (this.active?.job) this.resizeJob(this.active, size);
	}

	// A first allocation can happen before the shell owns the controlling
	// PTY group, so SIGWINCH is not sufficient to seed the editor. Query
	// before dispatching native input and again before spawning. The
	// caller serializes outer reads; a newer notification wins.
	async refreshWinsize(): Promise<void> {
		if (this.closed) return;
		if (this.idle.getWinsize) {
			const revision = this.sizeRevision,query=++this.queryRevision;
			const current = await this.idle.getWinsize();
			if (this.closed) return;
			if (revision === this.sizeRevision && query>this.appliedQuery) {
				this.appliedQuery=query;
				if(Object.keys(current).some(key => current[key as keyof GuestWinsize] !== this.size[key as keyof GuestWinsize]))this.applySize(current);
			}
		}
		while (this.idleResize && !this.closed) await this.idleResize;
	}

	async writeFromOuter(bytes: Uint8Array): Promise<void> {
		if (!this.active) {
			try { await this.refreshWinsize(); }
			catch (error) {
				// A transient query failure must not strand the read pump.
				// Retain the last size and deliver the bytes in input order.
				this.idle.error(error);
			}
		}
		this.write(bytes);
	}

	private resizeJob(f: Foreground, size: GuestWinsize): void {
		f.resizes = f.resizes.then(async () => {
			if (this.active !== f || f.exited || f.ended || !f.job) return;
			await f.job.resize(size.rows, size.columns, size.pixelWidth, size.pixelHeight);
		}).catch(error => { if (!f.exited && !f.ended && !this.closed) this.idle.error(error); });
	}
	private wake(f: Foreground): void {
		f.ready++;
		f.waitWritable?.();
		f.waitWritable = undefined;
	}
	private finish(f: Foreground): void {
		if (!f.exited || !f.ended || f.finished) return;
		f.finished = true;
		f.input.length = 0;
		this.wake(f);
		if (this.active === f) this.active = undefined;
		f.resolve(f.status!);
	}
	private fail(f: Foreground, error: unknown): void {
		if (f.finished) return;
		f.finished = true;
		f.input.length = 0;
		this.wake(f);
		if (this.active === f) this.active = undefined;
		f.reject(error);
		void f.job?.close().catch(this.idle.error);
	}

	private async flush(f: Foreground): Promise<void> {
		if (f.writing || !f.job || f.finished) return;
		f.writing = true;
		try {
			while (this.active === f && !this.closed && !f.exited && !f.ended && f.input.length) {
				const bytes = f.input[0], generation = f.ready;
				const count = await f.job.write(bytes).catch(error => { if (isAgain(error)) return 0; throw error; });
				if (this.active !== f || f.finished || f.exited || f.ended) break;
				if (count > 0 && count <= bytes.length) {
					if (count === bytes.length) f.input.shift();
					else f.input[0] = bytes.subarray(count);
				} else if (count !== 0) throw Error('Invalid PTY write count ' + count);
				// Readiness may have arrived before the write promise settled.
				if (count < bytes.length && generation === f.ready)
					await new Promise<void>(resolve => { f.waitWritable = resolve; });
			}
		} catch (error) {
			if (this.active === f && !f.exited && !f.ended && !this.closed) this.fail(f, error);
		} finally { f.writing = false; }
	}

	async run(spawn: PtySpawn, argv: readonly string[], options: Omit<GuestPtyOptions, keyof GuestWinsize>, onStart?: (job: GuestPty) => void): Promise<number> {
		if (this.closed || this.active) throw Error('Terminal is unavailable');
		let resolve!: (status: number) => void, reject!: (error: unknown) => void;
		const done = new Promise<number>((a,b) => {resolve=a;reject=b;});
		// A provider may call onExit/onEnd before its spawn promise resolves.
		void done.catch(() => {});
		const f: Foreground = {input:[],writing:false,ready:0,ended:false,exited:false,finished:false,done,resolve,reject,resizes:Promise.resolve()};
		this.active = f;
		const abort = () => { void f.job?.close().catch(this.idle.error); };
		options.signal?.addEventListener('abort', abort, {once:true});
		try {
			if (options.signal?.aborted) throw new DOMException('Aborted','AbortError');
			// Reserve above before awaiting any ioctl, so fast keys cannot reach
			// the shell. A concurrent resize notification wins over an older
			// query reply. For HTML, the viewport already supplies geometry.
			if (this.idle.getWinsize) await this.refreshWinsize();
			if (this.closed || options.signal?.aborted) throw new DOMException('Aborted','AbortError');
			const initial = this.winsize;
			f.job = await spawn(argv, {...options,...initial}, {
				onData: bytes => {
					if (this.closed || this.active !== f) return;
					return this.idle.output(bytes);
				},
				onExit: status => { f.exited=true;f.status=status;this.wake(f);this.finish(f); },
				onEnd: () => {f.ended=true;this.wake(f);this.finish(f);},
				onWritable: () => this.wake(f),
			});
			onStart?.(f.job);
			if (this.closed || options.signal?.aborted) await f.job.close();
			else if (!f.finished) {
				if (Object.keys(initial).some(key => initial[key as keyof GuestWinsize] !== this.size[key as keyof GuestWinsize]))
					this.resizeJob(f, this.size);
				void this.flush(f);
			}
			// wait() is the authoritative exit status; onEnd is independent.
			void f.job.wait().then(status => {f.exited=true;f.status=status;this.wake(f);this.finish(f);}, error => this.fail(f,error));
			return await done;
		} catch (error) {
			this.fail(f,error);
			throw error;
		} finally {
			options.signal?.removeEventListener('abort',abort);
			await f.job?.close();
		}
	}
	async signal(signum: number): Promise<void> { await this.active?.job?.signal(signum); }
	close(): void {
		this.closed = true;
		if (this.active) {
			const f = this.active;
			f.input.length=0;
			this.wake(f);
			void f.job?.close().catch(this.idle.error);
		}
	}
}

// Native VTE bridge and HTML terminal each register their own transport;
// the command adapter chooses by the authenticated shell caller PID.
const ports = new Map<number, TerminalPtyPort>();
export function registerTerminalPort(pid: number, port: TerminalPtyPort): () => void {
	if (ports.has(pid)) throw Error('Terminal port already registered for PID ' + pid);
	ports.set(pid,port);
	return () => { if (ports.get(pid) === port) ports.delete(pid); port.close(); };
}
export const terminalPort = (pid: number): TerminalPtyPort | undefined => ports.get(pid);

// The Dusk owner supplies a resolved foreground invocation. No global
// browser key listener or app-name switch is involved.
export type ForegroundLauncher = (
	callerPid: number, command: string, args: string[],
	options: {cwd?: string; env?: Record<string,string>},
	onStart: (pid: number, signal: (signum: number) => Promise<void>) => void
) => Promise<number> | undefined;
let foregroundLauncher: ForegroundLauncher | undefined;
export const setForegroundLauncher = (launcher: ForegroundLauncher): void => { foregroundLauncher = launcher; };
export const launchForeground: ForegroundLauncher = (...args) => foregroundLauncher?.(...args);
