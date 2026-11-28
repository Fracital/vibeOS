// The Module object proc-worker.js (wasm/xfce/session-wasm/www/proc-worker.js)
// passes to a program factory, as Emscripten's MODULARIZE factories take it,
// and the process-wide state the runtime keeps about it. The JS BusyBox
// image is a factory of the same shape, so proc-worker.js starts it the way
// it starts busybox.wasm.

export interface KMessage {
	op: number | 'cancel';
	token: number;
	as?: number;
	a?: number;
	b?: number;
	c?: number;
	bytes?: Uint8Array | null;
}

export interface SpawnRequest {
	token: number;
	path: string;
	argv: string[];
	envp: string[];
	cwd: string;
	detached: boolean;
	stdoutFd: number;
	stderrFd: number;
	fds: unknown[];
	sigign: number[];
}

export interface KfsInfo {
	mounts: [string, number][];
	devices: [string, number] | null;
	proc: [string, number][];
	gen: SharedArrayBuffer;
	slots: SharedArrayBuffer | null;
}

export interface InheritedFd {
	fd: number;
	id?: number;
	kind?: number;
	flags: number;
	index?: number;
	kh?: number;
	path?: string;
	pos?: number;
}

export interface VibeosProc {
	counters?: boolean;
	pid: number;
	ppid: number;
	pgid: number;
	sid: number;
	fds: InheritedFd[];
	sigign: number[];
	kfs: KfsInfo | null;
	cwd: string | null;
	inbox(ptr: number, cap: number, memory: { buffer: SharedArrayBuffer }, heapMax: number, cpuPtr: number, livePtr?: number, liveCount?: number): void;
	spawn(req: SpawnRequest): void;
	kill(token: number, target: number, signal: number): void;
	k(msg: KMessage): void;
	exiting(code: number): void;
}

export interface ModuleArg {
	arguments: string[];
	thisProgram: string;
	vibeosProc?: VibeosProc;
	print?: (text: string) => void;
	printErr?: (text: string) => void;
	preRun?: ((m: ModuleArg) => void)[] | ((m: ModuleArg) => void);
	onExit?: (code: number) => void;
	onAbort?: (what: unknown) => void;
	// filled by the runtime before preRun, as Emscripten exports them
	// (-sEXPORTED_RUNTIME_METHODS=FS,ENV)
	FS?: any;
	ENV?: Record<string, string | undefined>;
	vibeosFiles?: any;
	vibeosK?: any;
	[key: string]: unknown;
}

// the module of this process, set once by the factory
export const M: { mod: ModuleArg | null } = { mod: null };

export function mod(): ModuleArg {
	if (M.mod == null) throw new Error('busybox-js: no module');
	return M.mod;
}

// errno of the one thread
export const errnoState = { errno: 0 };

// exit () and _exit () unwind the JS stack to the entry point, which ends
// the process; a vfork () child's _exit () or execve () unwinds to vfork ()
export class ExitStatus {
	status: number;
	constructor(status: number) {
		this.status = status;
	}
}

export class VforkReturn {
	pid: number;
	constructor(pid: number) {
		this.pid = pid;
	}
}
