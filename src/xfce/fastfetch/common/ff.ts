// The state one fastfetch.wasm process has and the JS port keeps per
// invocation: `instance` (common/init.c), the musl stdout FILE and stderr,
// exit (), and a cache for the detectors' static results (FF_DETECT_ONCE,
// a function-local `static` in C). Concurrent invocations never share it.
import type { Guest } from '../guest';
import type { FFinstance } from './instance';

export class FFExit extends Error {
	constructor(public readonly status: number) { super('exit ' + status); }
}

// one write (2) to fd 1 or 2, in the order the process issued them
export interface OutChunk { fd: 1 | 2; data: string }

// musl src/stdio: stdout is line buffered when TIOCGWINSZ succeeds on fd 1,
// fully buffered with BUFSIZ (1024) otherwise, unbuffered after setvbuf
// (_IONBF). __fwritex writes the buffer and the data together when the data
// does not fit, and on a line buffered FILE everything up to the last '\n'.
// stderr is unbuffered.
export class StdoutFile {
	buf = '';
	lbf: boolean;
	unbuffered = false;
	readonly size = 1024;
	constructor(private readonly emit: (fd: 1 | 2, data: string) => void, tty: boolean) { this.lbf = tty; }
	write(s: string): void {
		if (!s) return;
		if (this.unbuffered) { this.emit(1, s); return; }
		if (s.length > this.size - this.buf.length) { this.emit(1, this.buf + s); this.buf = ''; return; }
		if (this.lbf) {
			const i = s.lastIndexOf('\n');
			if (i >= 0) {
				this.emit(1, this.buf + s.slice(0, i + 1));
				this.buf = '';
				s = s.slice(i + 1);
			}
		}
		this.buf += s;
	}
	// putc_unlocked / __overflow
	putc(c: string): void {
		if (this.unbuffered) { this.emit(1, c); return; }
		if (this.buf.length !== this.size && !(this.lbf && c === '\n')) { this.buf += c; return; }
		this.emit(1, this.buf + c);
		this.buf = '';
	}
	flush(): void { if (this.buf) { this.emit(1, this.buf); this.buf = ''; } }
	setUnbuffered(): void { this.flush(); this.unbuffered = true; }
}

export class FF {
	readonly chunks: OutChunk[] = [];
	readonly stdout: StdoutFile;
	instance!: FFinstance;
	// FF_DETECT_ONCE results and other C `static` state, by name
	readonly statics = new Map<string, unknown>();
	// atexit handlers, run in reverse order by exit ()
	readonly atexit: (() => void)[] = [];
	// where the CLI adapter streams chunks as they are written (watch mode)
	onChunk?: (chunk: OutChunk) => void;
	constructor(readonly guest: Guest) {
		const emit = (fd: 1 | 2, data: string) => { const chunk = { fd, data }; this.chunks.push(chunk); this.onChunk?.(chunk); };
		this.stdout = new StdoutFile(emit, guest.isatty(1));
		this.emitDirect = emit;
	}
	private readonly emitDirect: (fd: 1 | 2, data: string) => void;
	// write (fd, ...) bypassing stdio
	writeFd(fd: 1 | 2, data: string): void { if (data) this.emitDirect(fd, data); }
	// fputs / fwrite / printf to stdout
	out(s: string): void { this.stdout.write(s); }
	putchar(c: string): void { this.stdout.putc(c); }
	// fputs / fprintf to stderr (unbuffered)
	err(s: string): void { this.writeFd(2, s); }
	fflush(): void { this.stdout.flush(); }
	exit(status: number): never {
		throw new FFExit(status);
	}
	// exit () after the program's handlers, the stdio flush; status as waitpid sees it
	finish(status: number): number {
		while (this.atexit.length) this.atexit.pop()!();
		this.fflush();
		return status & 0xff;
	}
	once<T>(key: string, init: () => T): T {
		if (this.statics.has(key)) return this.statics.get(key) as T;
		const v = init();
		this.statics.set(key, v);
		return v;
	}
	async onceAsync<T>(key: string, init: () => Promise<T>): Promise<T> {
		if (this.statics.has(key)) return await (this.statics.get(key) as Promise<T>);
		const p = init();
		this.statics.set(key, p);
		return await p;
	}
	stdoutText(): string { return this.chunks.filter(c => c.fd === 1).map(c => c.data).join(''); }
	stderrText(): string { return this.chunks.filter(c => c.fd === 2).map(c => c.data).join(''); }
}
